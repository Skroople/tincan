package main

import (
	"errors"
	"flag"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/stun/v3"
	"github.com/pion/webrtc/v4"
)

const (
	appSTUN    = "stun.cloudflare.com:3478" // the one Tincan uses
	secondSTUN = "stun.l.google.com:19302"
	connectFor = 10 * time.Second
)

// route connects two network adapters of this PC through the internet, as two homes would.
// It never prints an address, because results end up in a public repository.
func route(args []string) int {
	flags := flag.NewFlagSet("route", flag.ExitOnError)
	a := flags.String("a", "", "address of the first adapter")
	b := flags.String("b", "", "address of the second adapter")
	tries := flags.Int("tries", 10, "number of connections")
	hold := flags.Duration("hold", time.Minute, "how long the last connection stays open")
	_ = flags.Parse(args)

	var ends [2]netip.Addr
	var public [2]netip.Addr
	changes := false
	for i, text := range []string{*a, *b} {
		address, err := netip.ParseAddr(text)
		if err != nil {
			fmt.Println("Give the two addresses with --a and --b")
			return 1
		}
		first, second, err := publicPorts(address)
		if err != nil {
			fmt.Printf("Network %d does not reach the internet: %v\n", i+1, hideAddresses(err))
			return 1
		}
		ends[i], public[i] = address, first.Addr()
		if portsDiffer(first, second) {
			changes = true
			fmt.Printf("Network %d gives each destination a different port, which makes direct connections harder\n", i+1)
		} else {
			fmt.Printf("Network %d keeps its port\n", i+1)
		}
	}
	if public[0] == public[1] {
		fmt.Println("Both ends use the same network")
		return 1
	}

	good := 0
	for try := 1; try <= *tries; try++ {
		stay := time.Duration(0)
		if try == *tries {
			stay = *hold
		}
		result, err := connectOnce(ends[0], ends[1], stay)
		if err != nil {
			fmt.Printf("try %d: failed, %v\n", try, hideAddresses(err))
			continue
		}
		good++
		fmt.Printf("try %d: %s\n", try, result)
	}
	fmt.Printf("%d of %d\n", good, *tries)
	switch {
	case good == *tries:
		return 0
	case changes:
		return 2
	}
	return 1
}

// publicPorts asks two servers which public address and port they see for one socket.
func publicPorts(local netip.Addr) (first, second netip.AddrPort, err error) {
	conn, err := net.ListenUDP("udp", net.UDPAddrFromAddrPort(netip.AddrPortFrom(local, 0)))
	if err != nil {
		return first, second, err
	}
	defer conn.Close()
	if first, err = askSTUN(conn, appSTUN); err == nil {
		second, err = askSTUN(conn, secondSTUN)
	}
	return first, second, err
}

func askSTUN(conn *net.UDPConn, server string) (netip.AddrPort, error) {
	network := "udp4"
	if conn.LocalAddr().(*net.UDPAddr).IP.To4() == nil {
		network = "udp6"
	}
	to, err := net.ResolveUDPAddr(network, server)
	if err != nil {
		return netip.AddrPort{}, err
	}
	request := stun.MustBuild(stun.TransactionID, stun.BindingRequest)
	buffer := make([]byte, 1500)
	for range 5 {
		if _, err := conn.WriteToUDP(request.Raw, to); err != nil {
			return netip.AddrPort{}, err
		}
		_ = conn.SetReadDeadline(time.Now().Add(time.Second))
		for {
			n, _, err := conn.ReadFromUDP(buffer)
			if err != nil {
				break
			}
			answer := &stun.Message{Raw: slices.Clone(buffer[:n])}
			var seen stun.XORMappedAddress
			if answer.Decode() == nil && answer.TransactionID == request.TransactionID && seen.GetFrom(answer) == nil {
				address, _ := netip.AddrFromSlice(seen.IP)
				return netip.AddrPortFrom(address.Unmap(), uint16(seen.Port)), nil
			}
		}
	}
	return netip.AddrPort{}, errors.New("no answer from " + server)
}

func portsDiffer(first, second netip.AddrPort) bool { return first != second }

// connectOnce opens a connection between the adapters, sends 100 messages and waits for the echoes.
func connectOnce(a, b netip.Addr, stay time.Duration) (string, error) {
	caller, err := newEnd(a)
	if err != nil {
		return "", err
	}
	defer caller.Close()
	callee, err := newEnd(b)
	if err != nil {
		return "", err
	}
	defer callee.Close()

	callee.OnDataChannel(func(channel *webrtc.DataChannel) {
		channel.OnMessage(func(m webrtc.DataChannelMessage) { _ = channel.Send(m.Data) })
	})
	channel, err := caller.CreateDataChannel("probe", nil)
	if err != nil {
		return "", err
	}
	open, echo := make(chan struct{}), make(chan struct{}, 1)
	channel.OnOpen(func() { close(open) })
	channel.OnMessage(func(webrtc.DataChannelMessage) { echo <- struct{}{} })

	began := time.Now()
	if err := exchange(caller, callee); err != nil {
		return "", err
	}
	select {
	case <-open:
	case <-time.After(connectFor):
		return "", fmt.Errorf("no connection within %v", connectFor)
	}
	took := time.Since(began)

	ping := func() (time.Duration, error) {
		sent := time.Now()
		if err := channel.SendText("x"); err != nil {
			return 0, err
		}
		select {
		case <-echo:
			return time.Since(sent), nil
		case <-time.After(5 * time.Second):
			return 0, errors.New("the connection went silent")
		}
	}
	trips := make([]time.Duration, 100)
	for i := range trips {
		if trips[i], err = ping(); err != nil {
			return "", err
		}
	}
	slices.Sort(trips)
	for end := time.Now().Add(stay); time.Now().Before(end); time.Sleep(time.Second) {
		if _, err := ping(); err != nil {
			return "", err
		}
	}

	pair, err := caller.SCTP().Transport().ICETransport().GetSelectedCandidatePair()
	if err != nil {
		return "", err
	}
	result := fmt.Sprintf("connected in %.1f s, %s to %s, round trip %d ms", took.Seconds(), pair.Local.Typ, pair.Remote.Typ, trips[50].Milliseconds())
	if stay > 0 {
		result += fmt.Sprintf(", held %.0f s", stay.Seconds())
	}
	return result, nil
}

// newEnd uses one adapter only. The filter also ties the socket that finds the public address to it.
func newEnd(only netip.Addr) (*webrtc.PeerConnection, error) {
	settings := webrtc.SettingEngine{}
	settings.SetIPFilter(func(ip net.IP) bool {
		address, ok := netip.AddrFromSlice(ip)
		return ok && address.Unmap() == only
	})
	settings.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	api := webrtc.NewAPI(webrtc.WithSettingEngine(settings))
	return api.NewPeerConnection(webrtc.Configuration{ICEServers: []webrtc.ICEServer{{URLs: []string{"stun:" + appSTUN}}}})
}

// exchange connects two ends that know each other's public addresses only.
func exchange(caller, callee *webrtc.PeerConnection) error {
	offer, err := caller.CreateOffer(nil)
	if err != nil {
		return err
	}
	if offer, err = gather(caller, offer); err != nil {
		return err
	}
	if err = callee.SetRemoteDescription(offer); err != nil {
		return err
	}
	answer, err := callee.CreateAnswer(nil)
	if err != nil {
		return err
	}
	if answer, err = gather(callee, answer); err != nil {
		return err
	}
	return caller.SetRemoteDescription(answer)
}

func gather(pc *webrtc.PeerConnection, description webrtc.SessionDescription) (webrtc.SessionDescription, error) {
	done := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(description); err != nil {
		return description, err
	}
	<-done
	description = *pc.LocalDescription()
	description.SDP = onlyPublic(description.SDP)
	if !strings.Contains(description.SDP, "typ srflx") {
		return description, errors.New("no public address found")
	}
	return description, nil
}

// onlyPublic removes home addresses, so that two ends on one PC cannot take the short way.
func onlyPublic(sdp string) string {
	lines := strings.SplitAfter(sdp, "\r\n")
	return strings.Join(slices.DeleteFunc(lines, func(line string) bool {
		return strings.HasPrefix(line, "a=candidate:") && !strings.Contains(line, " typ srflx")
	}), "")
}

// hideAddresses keeps only the last part of a network error, which names no address.
func hideAddresses(err error) error {
	var wrapped *net.OpError
	if errors.As(err, &wrapped) {
		return wrapped.Err
	}
	return err
}
