package room

import (
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

const (
	large = "l"
	small = "s"
	// Key frames are large, so viewers who need one at the same time share it.
	keyFrameGap = 500 * time.Millisecond
	// A size that is this far behind the other one has stopped: the sender's connection no longer carries it.
	stoppedAfter = 600 * time.Millisecond
	videoClock   = 90000
)

// source is one camera, screen or screen sound that someone sends.
type source struct {
	pc    *webrtc.PeerConnection
	clock uint32
	outs  atomic.Pointer[[]*out] // who gets it
	mu    sync.Mutex
	sizes map[string]*size
}

type size struct {
	ssrc  webrtc.SSRC
	last  time.Time // latest packet
	asked time.Time // latest key frame request
	bytes int       // since the last count
	rate  float64   // bits per second, falls slowly
}

// out is one line on which a viewer receives.
type out struct {
	track *webrtc.TrackLocalStaticRTP
	mu    sync.Mutex
	from  *source
	want  string // the size to send, off for nothing
	now   string // the size being sent

	seqShift uint16
	tsShift  uint32
	lastSeq  uint16
	lastTS   uint32
	lastAt   time.Time
}

// off is no possible size name: sound has the empty one.
const off = "-"

func newSource(pc *webrtc.PeerConnection, clock uint32) *source {
	s := &source{pc: pc, clock: clock, sizes: map[string]*size{}}
	s.outs.Store(&[]*out{})
	return s
}

// receive passes one size on until it ends.
func (s *source) receive(track *webrtc.TrackRemote) {
	name := track.RID()
	s.mu.Lock()
	if s.sizes[name] != nil || (s.clock == videoClock && name != large && name != small) {
		s.mu.Unlock()
		return
	}
	s.sizes[name] = &size{ssrc: track.SSRC(), last: time.Now()}
	s.mu.Unlock()
	for {
		packet, _, err := track.ReadRTP()
		if err != nil {
			return
		}
		now := time.Now()
		s.mu.Lock()
		s.sizes[name].last = now
		s.sizes[name].bytes += packet.MarshalSize()
		s.mu.Unlock()
		// A viewer can change to another picture only where it is complete.
		start := s.clock != videoClock || startsKeyFrame(packet.Payload)
		for _, o := range *s.outs.Load() {
			o.write(s, name, packet, start, now)
		}
	}
}

// count brings the rates up to date after `passed`. A screen that stands still needs almost nothing, and much a moment
// later, so the rate falls slowly.
func (s *source) count(passed time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, z := range s.sizes {
		z.rate = max(float64(z.bytes*8)/passed.Seconds(), z.rate*0.9)
		z.bytes = 0
	}
}

// rates returns the bits per second of the small and the large size. Large is 0 when there is only one size.
func (s *source) rates() (low, high int, lowName string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if sound := s.sizes[""]; sound != nil {
		return int(sound.rate), 0, ""
	}
	l, m := s.sizes[large], s.sizes[small]
	switch {
	case l == nil && m == nil:
		return 0, 0, off
	case m == nil || l != nil && l.last.Sub(m.last) > stoppedAfter:
		return int(l.rate), 0, large
	case l == nil || m.last.Sub(l.last) > stoppedAfter:
		return int(m.rate), 0, small
	}
	return int(m.rate), int(l.rate), small
}

// askKeyFrame asks the sender, unless it was asked a moment ago.
func (s *source) askKeyFrame(name string) {
	if s.clock != videoClock {
		return
	}
	s.mu.Lock()
	z := s.sizes[name]
	if z == nil || time.Since(z.asked) < keyFrameGap {
		s.mu.Unlock()
		return
	}
	z.asked = time.Now()
	request := []rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: uint32(z.ssrc)}}
	s.mu.Unlock()
	_ = s.pc.WriteRTCP(request)
}

// show changes what the viewer gets. The size changes at the next key frame, which would not get through a full
// connection, so there the old size stops at once.
func (o *out) show(from *source, want string, full bool) {
	o.mu.Lock()
	if o.from != from {
		o.from, o.now = from, off
	}
	if o.want = want; want == off || full && o.now != want {
		o.now = off
	}
	// Into a full connection it is asked for the next time, when what waits on the way has arrived.
	waiting := o.now != o.want && !full
	o.mu.Unlock()
	if waiting && from != nil {
		from.askKeyFrame(want)
	}
}

// askKeyFrame asks for a complete picture of what the viewer gets.
func (o *out) askKeyFrame() {
	o.mu.Lock()
	from, name := o.from, o.now
	o.mu.Unlock()
	if from != nil && name != off {
		from.askKeyFrame(name)
	}
}

// level says which size the viewer was given last, when the small one has the name `low`.
func (o *out) level(low string) level {
	o.mu.Lock()
	defer o.mu.Unlock()
	switch o.want {
	case off:
		return nothing
	case low:
		return lowLevel
	}
	return highLevel
}

func (o *out) write(from *source, name string, packet *rtp.Packet, start bool, now time.Time) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.from != from || o.want == off {
		return
	}
	if name != o.now {
		if name != o.want || !start {
			return
		}
		o.align(packet, now)
		o.now = name
	}
	next := *packet
	next.SequenceNumber += o.seqShift
	next.Timestamp += o.tsShift
	// Extension numbers were agreed with the sender, and mean something else to the viewer.
	next.Extension, next.Extensions = false, nil
	if o.lastAt.IsZero() || int16(next.SequenceNumber-o.lastSeq) > 0 {
		o.lastSeq, o.lastTS = next.SequenceNumber, next.Timestamp
	}
	o.lastAt = now
	_ = o.track.WriteRTP(&next)
}

// align makes another picture continue the numbers that the viewer has already seen.
func (o *out) align(packet *rtp.Packet, now time.Time) {
	if o.lastAt.IsZero() {
		return
	}
	passed := uint32(now.Sub(o.lastAt).Seconds() * float64(o.from.clock))
	o.seqShift = o.lastSeq + 1 - packet.SequenceNumber
	o.tsShift = o.lastTS + max(passed, 1) - packet.Timestamp
}

// startsKeyFrame looks for the picture settings that H.264 senders put in front of every complete picture (RFC 6184).
func startsKeyFrame(body []byte) bool {
	const settings, group, split = 7, 24, 28
	if len(body) < 2 {
		return false
	}
	switch body[0] & 31 {
	case settings:
		return true
	case split:
		return body[1]&0x80 != 0 && body[1]&31 == settings
	case group:
		for rest := body[1:]; len(rest) > 2; {
			if rest[2]&31 == settings {
				return true
			}
			length := 2 + int(rest[0])<<8 + int(rest[1])
			if length >= len(rest) {
				return false
			}
			rest = rest[length:]
		}
	}
	return false
}
