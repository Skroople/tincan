package room

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"regexp"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

const (
	keyNAL   = 0x67 // starts a key frame
	deltaNAL = 0x41
)

// got is one packet as a viewer sees it.
type got struct {
	from, size byte
	key        bool
	n          uint32
	seq        uint16
	ts         uint32
}

// person is a client with the same lines as Tincan's window.
type person struct {
	pc       *webrtc.PeerConnection
	in       [7]chan got
	sending  atomic.Bool
	requests atomic.Int32 // key frames asked of this person
}

// join connects a client. Its camera and screen send both sizes, and a key frame whenever one is asked for.
func join(t *testing.T, r *Room, id string) *person {
	t.Helper()
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	check(t, err)
	t.Cleanup(func() { _ = pc.Close() })
	p := &person{pc: pc}
	p.sending.Store(true)
	for i := range p.in {
		p.in[i] = make(chan got, 20000)
		kind := webrtc.RTPCodecTypeVideo
		if i == soundIn {
			kind = webrtc.RTPCodecTypeAudio
		}
		_, err := pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly})
		check(t, err)
	}
	pc.OnTrack(func(track *webrtc.TrackRemote, receiver *webrtc.RTPReceiver) {
		line := lineOf(pc, receiver)
		for {
			packet, _, err := track.ReadRTP()
			if err != nil {
				return
			}
			if b := packet.Payload; len(b) > 6 {
				p.in[line] <- got{b[1], b[2], b[0] == keyNAL, binary.BigEndian.Uint32(b[3:]), packet.SequenceNumber, packet.Timestamp}
			}
		}
	})
	p.send(t, id[0], cameraOut, webrtc.MimeTypeH264, "l", "s")
	p.send(t, id[0], screenOut, webrtc.MimeTypeH264, "l", "s")
	p.send(t, id[0], soundOut, webrtc.MimeTypeOpus, "")
	offer, err := pc.CreateOffer(nil)
	check(t, err)
	gathered := webrtc.GatheringCompletePromise(pc)
	check(t, pc.SetLocalDescription(offer))
	<-gathered
	answer, err := r.Join(id, *pc.LocalDescription(), true)
	check(t, err)
	tracks := regexp.MustCompile("a=msid:.*").FindAllString(answer.SDP, -1)
	slices.Sort(tracks)
	if len(tracks) != 7 || len(slices.Compact(tracks)) != 7 {
		t.Fatalf("browsers refuse two lines with the same track: %q", tracks)
	}
	check(t, pc.SetRemoteDescription(answer))
	return p
}

func (p *person) send(t *testing.T, name byte, line int, mime string, sizes ...string) {
	t.Helper()
	var sender *webrtc.RTPSender
	for _, size := range sizes {
		options := []func(*webrtc.TrackLocalStaticRTP){}
		if size != "" {
			options = append(options, webrtc.WithRTPStreamID(size))
		}
		track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: mime}, fmt.Sprint("line", line), "me", options...)
		check(t, err)
		if sender == nil {
			transceiver, err := p.pc.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
			check(t, err)
			sender = transceiver.Sender()
		} else {
			check(t, sender.AddEncoding(track))
		}
		var wantKey atomic.Bool
		wantKey.Store(true)
		stop := make(chan struct{})
		t.Cleanup(sync.OnceFunc(func() { close(stop) }))
		go func(sender *webrtc.RTPSender) {
			for {
				var packets []rtcp.Packet
				var err error
				if size == "" {
					packets, _, err = sender.ReadRTCP()
				} else {
					packets, _, err = sender.ReadSimulcastRTCP(size)
				}
				if err != nil {
					return
				}
				for _, packet := range packets {
					if _, ok := packet.(*rtcp.PictureLossIndication); ok {
						p.requests.Add(1)
						wantKey.Store(true)
					}
				}
			}
		}(sender)
		go func(sender *webrtc.RTPSender) {
			tick := time.NewTicker(10 * time.Millisecond)
			defer tick.Stop()
			for n := uint32(1); ; n++ {
				select {
				case <-stop:
					return
				case <-tick.C:
				}
				if !p.sending.Load() || p.pc.ConnectionState() != webrtc.PeerConnectionStateConnected {
					continue
				}
				body := bytes.Repeat([]byte{0}, 200)
				body[0], body[1], body[2] = deltaNAL, name, '-'
				if size != "" {
					body[2] = size[0]
				}
				if wantKey.Swap(false) {
					body[0] = keyNAL
				}
				binary.BigEndian.PutUint32(body[3:], n)
				packet := &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: uint16(n), Timestamp: n * 900}, Payload: body}
				for _, e := range sender.GetParameters().HeaderExtensions {
					switch e.URI {
					case "urn:ietf:params:rtp-hdrext:sdes:mid":
						_ = packet.SetExtension(uint8(e.ID), []byte(fmt.Sprint(line)))
					case "urn:ietf:params:rtp-hdrext:sdes:rtp-stream-id":
						if size != "" {
							_ = packet.SetExtension(uint8(e.ID), []byte(size))
						}
					}
				}
				_ = track.WriteRTP(packet)
			}
		}(sender)
	}
}

func TestCameraReachesTheRightLine(t *testing.T) {
	t.Parallel()
	r := start(t)
	ada, _, ece := join(t, r, "ada"), join(t, r, "can"), join(t, r, "ece")
	r.Lines("ada", []string{"", "can", "ece"})
	r.Lines("ece", []string{"ada"})
	if first := next(t, ada.in[1]); !first.key {
		t.Fatalf("started without a key frame: %+v", first)
	}
	expectFrom(t, ada.in[1], 'c')
	expectFrom(t, ada.in[2], 'e')
	expectFrom(t, ece.in[0], 'a')
	expectNothing(t, ada.in[0])
	expectNothing(t, ada.in[3])
	expectNothing(t, ada.in[screenIn])
}

func TestScreenAndSoundReachEveryoneElse(t *testing.T) {
	t.Parallel()
	r := start(t)
	ada, can, ece := join(t, r, "ada"), join(t, r, "can"), join(t, r, "ece")
	r.Screen("can")
	for _, p := range []*person{ada, ece} {
		expectFrom(t, p.in[screenIn], 'c')
		expectFrom(t, p.in[soundIn], 'c')
	}
	expectNothing(t, can.in[screenIn])
	r.Screen("")
	time.Sleep(200 * time.Millisecond)
	drain(ada.in[screenIn])
	expectNothing(t, ada.in[screenIn])
}

func TestLineChangesToAnotherPerson(t *testing.T) {
	t.Parallel()
	r := start(t)
	ada := join(t, r, "ada")
	join(t, r, "can")
	join(t, r, "ece")
	r.Lines("ada", []string{"can"})
	before := expectFrom(t, ada.in[0], 'c')
	r.Lines("ada", []string{"ece"})
	for {
		p := next(t, ada.in[0])
		if p.seq != before.seq+1 {
			t.Fatalf("sequence %d after %d", p.seq, before.seq)
		}
		if p.from == 'e' {
			if !p.key {
				t.Fatal("the new picture did not start with a key frame")
			}
			if step := p.ts - before.ts; step == 0 || step > 3*90000 {
				t.Fatalf("the time went on by %d", step)
			}
			return
		}
		before = p
	}
}

func TestLeavingEndsOnlyTheirOwn(t *testing.T) {
	t.Parallel()
	r := start(t)
	ada, can := join(t, r, "ada"), join(t, r, "can")
	join(t, r, "ece")
	r.Lines("ada", []string{"can", "ece"})
	expectFrom(t, ada.in[0], 'c')
	expectFrom(t, ada.in[1], 'e')
	r.Leave("can")
	waitFor(t, "can's connection ends", func() bool { return can.pc.ConnectionState() != webrtc.PeerConnectionStateConnected })
	drain(ada.in[0])
	drain(ada.in[1])
	expectFrom(t, ada.in[1], 'e')
	expectNothing(t, ada.in[0])
}

func TestJoiningAgainReplacesTheOldConnection(t *testing.T) {
	t.Parallel()
	r := start(t)
	ada, can := join(t, r, "ada"), join(t, r, "can")
	r.Lines("ada", []string{"can"})
	r.Lines("can", []string{"ada"})
	expectFrom(t, ada.in[0], 'c')
	again := join(t, r, "can")
	waitFor(t, "the old connection ends", func() bool { return can.pc.ConnectionState() != webrtc.PeerConnectionStateConnected })
	drain(ada.in[0])
	expectFrom(t, ada.in[0], 'c')
	expectFrom(t, again.in[0], 'a') // The lines are remembered.
}

func TestOfferWithOtherLinesIsRefused(t *testing.T) {
	t.Parallel()
	r := start(t)
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	check(t, err)
	defer pc.Close()
	_, err = pc.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo)
	check(t, err)
	offer, err := pc.CreateOffer(nil)
	check(t, err)
	if _, err := r.Join("ada", offer, true); err == nil {
		t.Fatal("accepted an offer with one line")
	}
	if _, err := r.Join("ada", webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: "nonsense"}, true); err == nil {
		t.Fatal("accepted nonsense")
	}
}

func TestKeyFrameRequestsReachTheSender(t *testing.T) {
	t.Parallel()
	r := start(t)
	ada, can := join(t, r, "ada"), join(t, r, "can")
	r.Lines("ada", []string{"can"})
	expectFrom(t, ada.in[0], 'c')
	time.Sleep(2 * keyFrameGap)
	before := can.requests.Load()
	var ssrc uint32
	for _, transceiver := range ada.pc.GetTransceivers()[:1] {
		ssrc = uint32(transceiver.Receiver().Track().SSRC())
	}
	check(t, ada.pc.WriteRTCP([]rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: ssrc}}))
	waitFor(t, "a request", func() bool { return can.requests.Load() > before })
}

func TestStartsKeyFrame(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name string
		body []byte
		want bool
	}{
		{"settings alone", []byte{0x67, 1}, true},
		{"settings in a group", []byte{0x78, 0, 2, 0x67, 1, 0, 2, 0x68, 1}, true},
		{"settings after a marker in a group", []byte{0x78, 0, 2, 0x09, 1, 0, 2, 0x67, 1}, true},
		{"first part of split settings", []byte{0x7c, 0x87, 1}, true},
		{"later part", []byte{0x7c, 0x07, 1}, false},
		{"normal picture", []byte{0x41, 1}, false},
		{"cut short", []byte{0x78, 0}, false},
		{"empty", nil, false},
	} {
		if got := startsKeyFrame(c.body); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}

// ---- helpers ----

func start(t *testing.T) *Room {
	t.Helper()
	r, err := New(func(bool) {})
	check(t, err)
	t.Cleanup(r.Close)
	return r
}

// expectFrom reads 50 packets and wants all of them from one person and one size, without a gap. It returns the last one.
func expectFrom(t *testing.T, in <-chan got, name byte) got {
	t.Helper()
	last := next(t, in)
	for range 50 {
		p := next(t, in)
		if p.from != name || p.seq != last.seq+1 {
			t.Fatalf("got %+v after %+v, want it from %c", p, last, name)
		}
		last = p
	}
	return last
}

func next(t *testing.T, in <-chan got) got {
	t.Helper()
	select {
	case p := <-in:
		return p
	case <-time.After(5 * time.Second):
		t.Fatal("no packet for 5 s")
	}
	return got{}
}

func expectNothing(t *testing.T, in <-chan got) {
	t.Helper()
	select {
	case p := <-in:
		t.Fatalf("got %+v, want nothing", p)
	case <-time.After(300 * time.Millisecond):
	}
}

func drain(in <-chan got) {
	for {
		select {
		case <-in:
		default:
			return
		}
	}
}

func waitFor(t *testing.T, what string, done func() bool) {
	t.Helper()
	for range 500 {
		if done() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("waited 5 s for %s", what)
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
