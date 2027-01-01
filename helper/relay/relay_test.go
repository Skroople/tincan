package relay

import (
	"bytes"
	"encoding/binary"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

// publish connects a client that sends 200 packets a second for every size in `sending`.
// Each payload starts with the size's letter and a counter. It reports every key frame request.
// Storing other sizes in `sending` changes what it sends from then on.
func publish(t *testing.T, r *Relay, id, first string, sizes ...string) (requests chan struct{}, sending *atomic.Value) {
	t.Helper()
	pc := client(t)
	var sender *webrtc.RTPSender
	tracks := map[string]*webrtc.TrackLocalStaticRTP{}
	for _, size := range sizes {
		track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8}, "video", id, webrtc.WithRTPStreamID(size))
		check(t, err)
		tracks[size] = track
		if sender == nil {
			sender, err = pc.AddTrack(track)
		} else {
			err = sender.AddEncoding(track)
		}
		check(t, err)
	}
	connect(t, pc, func(offer webrtc.SessionDescription) (webrtc.SessionDescription, error) { return r.Publish(id, offer) })

	requests, sending = make(chan struct{}, 100), &atomic.Value{}
	sending.Store(first)
	for _, size := range sizes {
		go func() {
			for {
				packets, _, err := sender.ReadSimulcastRTCP(size)
				if err != nil {
					return
				}
				for _, p := range packets {
					if _, ok := p.(*rtcp.PictureLossIndication); ok {
						requests <- struct{}{}
					}
				}
			}
		}()
	}

	extensions := map[string]uint8{}
	for _, e := range sender.GetParameters().HeaderExtensions {
		extensions[e.URI] = uint8(e.ID)
	}
	stop := make(chan struct{})
	t.Cleanup(func() { close(stop) })
	go func() {
		tick := time.NewTicker(5 * time.Millisecond)
		defer tick.Stop()
		for n := uint32(0); ; n++ {
			select {
			case <-stop:
				return
			case <-tick.C:
			}
			for _, size := range sending.Load().(string) {
				p := &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: uint16(n), Timestamp: n * 450}, Payload: payload(byte(size), n)}
				_ = p.Header.SetExtension(extensions["urn:ietf:params:rtp-hdrext:sdes:mid"], []byte("0"))
				_ = p.Header.SetExtension(extensions["urn:ietf:params:rtp-hdrext:sdes:rtp-stream-id"], []byte(string(size)))
				_ = tracks[string(size)].WriteRTP(p)
			}
		}
	}()
	return requests, sending
}

// watch returns the packets a viewer receives, closed when the video ends.
func watch(t *testing.T, r *Relay, id, publisher, size string) (<-chan *rtp.Packet, *webrtc.PeerConnection) {
	t.Helper()
	pc := client(t)
	_, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly})
	check(t, err)
	packets := make(chan *rtp.Packet, 5000)
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		defer close(packets)
		for {
			p, _, err := track.ReadRTP()
			if err != nil {
				return
			}
			packets <- p
		}
	})
	connect(t, pc, func(offer webrtc.SessionDescription) (webrtc.SessionDescription, error) {
		return r.Watch(id, publisher, size, offer)
	})
	return packets, pc
}

func TestPassesPacketsUnchanged(t *testing.T) {
	r := start(t)
	publish(t, r, "ada", "h", "h")
	packets, _ := watch(t, r, "can", "ada", "h")
	expectUnbroken(t, packets, 500)
}

func TestViewerGetsTheSizeItAskedFor(t *testing.T) {
	r := start(t)
	publish(t, r, "ada", "hl", "h", "l")
	packets, _ := watch(t, r, "can", "ada", "l")
	// The small size may start a moment later, so only what follows its first packet counts.
	for next(t, packets).Payload[0] != 'l' {
	}
	for range 300 {
		if size := next(t, packets).Payload[0]; size != 'l' {
			t.Fatalf("got size %c", size)
		}
	}
}

func TestLateViewerAsksForAKeyFrame(t *testing.T) {
	r := start(t)
	requests, _ := publish(t, r, "ada", "h", "h")
	first, _ := watch(t, r, "can", "ada", "h")
	next(t, first)
	// A slow viewer: the answer takes a second to arrive, so a request made before it is useless.
	pc := client(t)
	_, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo)
	check(t, err)
	connect(t, pc, func(offer webrtc.SessionDescription) (webrtc.SessionDescription, error) {
		answer, err := r.Watch("deniz", "ada", "h", offer)
		time.Sleep(time.Second)
		for len(requests) > 0 {
			<-requests
		}
		return answer, err
	})
	select {
	case <-requests:
	case <-time.After(time.Second):
		t.Fatal("no key frame request within 1 s")
	}
}

func TestSizeThatStopsIsReplaced(t *testing.T) {
	r := start(t)
	requests, sending := publish(t, r, "ada", "hl", "h", "l")
	packets, _ := watch(t, r, "can", "ada", "h")
	for next(t, packets).Payload[0] != 'h' {
	}
	time.Sleep(time.Second)
	for len(requests) > 0 {
		<-requests
	}
	sending.Store("l")
	last := next(t, packets)
	deadline := time.After(2 * time.Second)
	for {
		select {
		case p := <-packets:
			if step := p.SequenceNumber - last.SequenceNumber; step != 1 {
				t.Fatalf("the numbering jumped by %d", step)
			}
			if p.Payload[0] == 'l' {
				if step := p.Timestamp - last.Timestamp; step < 90*400 || step > 90*1000 {
					t.Fatalf("the clock moved by %d ms", step/90)
				}
				if len(requests) == 0 {
					time.Sleep(200 * time.Millisecond)
				}
				if len(requests) == 0 {
					t.Fatal("no key frame request for the other size")
				}
				return
			}
			last = p
		case <-deadline:
			t.Fatal("the other size did not take over within 2 s")
		}
	}
}

func TestVanishedViewerDoesNotHurtOthers(t *testing.T) {
	r := start(t)
	publish(t, r, "ada", "h", "h")
	staying, _ := watch(t, r, "can", "ada", "h")
	leaving, pc := watch(t, r, "deniz", "ada", "h")
	next(t, leaving)
	next(t, staying)
	check(t, pc.Close())
	expectUnbroken(t, staying, 500)
}

func TestMissingSizeFallsBack(t *testing.T) {
	r := start(t)
	publish(t, r, "ada", "h", "h", "l")
	packets, _ := watch(t, r, "can", "ada", "l")
	select {
	case p := <-packets:
		if p.Payload[0] != 'h' {
			t.Fatalf("got size %c", p.Payload[0])
		}
	case <-time.After(time.Second):
		t.Fatal("no picture within 1 s")
	}
}

func TestLeaveEndsTheVideo(t *testing.T) {
	r := start(t)
	publish(t, r, "ada", "h", "h")
	packets, _ := watch(t, r, "can", "ada", "h")
	next(t, packets)
	r.Leave("ada")
	deadline := time.After(2 * time.Second)
	for {
		select {
		case _, open := <-packets:
			if !open {
				return
			}
		case <-deadline:
			t.Fatal("the video did not end within 2 s")
		}
	}
}

// The relay takes input from the network, so a strange sender must not stop it for everyone.
func TestSecondTrackIsIgnored(t *testing.T) {
	r := start(t)
	pc := client(t)
	var tracks []*webrtc.TrackLocalStaticRTP
	for _, mime := range []string{webrtc.MimeTypeVP8, webrtc.MimeTypeOpus} {
		track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: mime}, mime, "ada")
		check(t, err)
		_, err = pc.AddTrack(track)
		check(t, err)
		tracks = append(tracks, track)
	}
	connect(t, pc, func(offer webrtc.SessionDescription) (webrtc.SessionDescription, error) {
		return r.Publish("ada", offer)
	})
	for n := uint32(0); n < 200; n++ {
		for _, track := range tracks {
			_ = track.WriteRTP(&rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: uint16(n), Timestamp: n * 450}, Payload: payload('h', n)})
		}
		time.Sleep(5 * time.Millisecond)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if p := r.sent["ada"]; p == nil || len(p.sizes) != 1 {
		t.Fatal("expected exactly one size")
	}
}

func TestNobodyJoinsAVideoThatEnded(t *testing.T) {
	r := start(t)
	publish(t, r, "ada", "h", "h")
	packets, _ := watch(t, r, "can", "ada", "h")
	next(t, packets)
	r.mu.Lock()
	p := r.sent["ada"]
	r.mu.Unlock()
	r.Leave("ada")
	// A viewer whose connection was still being set up when the sender left.
	if p.join("deniz", &viewer{pc: client(t)}) {
		t.Fatal("joined a video that ended")
	}
}

func TestUnknownPublisherIsAnError(t *testing.T) {
	r := start(t)
	pc := client(t)
	_, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo)
	check(t, err)
	offer, err := pc.CreateOffer(nil)
	check(t, err)
	if _, err := r.Watch("can", "nobody", "h", offer); err == nil {
		t.Fatal("expected an error")
	}
}

func start(t *testing.T) *Relay {
	t.Helper()
	r, err := New()
	check(t, err)
	t.Cleanup(r.Close)
	return r
}

func client(t *testing.T) *webrtc.PeerConnection {
	t.Helper()
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	check(t, err)
	t.Cleanup(func() { _ = pc.Close() })
	return pc
}

func connect(t *testing.T, pc *webrtc.PeerConnection, ask func(webrtc.SessionDescription) (webrtc.SessionDescription, error)) {
	t.Helper()
	offer, err := pc.CreateOffer(nil)
	check(t, err)
	gathered := webrtc.GatheringCompletePromise(pc)
	check(t, pc.SetLocalDescription(offer))
	<-gathered
	answer, err := ask(*pc.LocalDescription())
	check(t, err)
	check(t, pc.SetRemoteDescription(answer))
}

func next(t *testing.T, packets <-chan *rtp.Packet) *rtp.Packet {
	t.Helper()
	select {
	case p, open := <-packets:
		if !open {
			t.Fatal("the video ended")
		}
		return p
	case <-time.After(5 * time.Second):
		t.Fatal("no packet for 5 s")
	}
	return nil
}

func expectUnbroken(t *testing.T, packets <-chan *rtp.Packet, count int) {
	t.Helper()
	first := next(t, packets)
	n := binary.BigEndian.Uint32(first.Payload[1:])
	for i := 1; i < count; i++ {
		p := next(t, packets)
		if want := payload('h', n+uint32(i)); !bytes.Equal(p.Payload, want) {
			t.Fatalf("packet %d: got number %d, want %d", i, binary.BigEndian.Uint32(p.Payload[1:]), n+uint32(i))
		}
		if want := first.SequenceNumber + uint16(i); p.SequenceNumber != want {
			t.Fatalf("packet %d: sequence %d, want %d", i, p.SequenceNumber, want)
		}
	}
}

func payload(size byte, n uint32) []byte {
	p := bytes.Repeat([]byte{byte(n)}, 1000)
	p[0] = size
	binary.BigEndian.PutUint32(p[1:], n)
	return p
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
