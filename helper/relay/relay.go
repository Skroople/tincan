// Package relay passes one person's voice or video on to others, without decoding it.
package relay

import (
	"errors"
	"sync"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

const (
	// A size that sent nothing for this long counts as missing, and its viewers get another one.
	quiet = 500 * time.Millisecond
	// Key frames are large, so viewers joining together share one.
	keyFrameGap = 500 * time.Millisecond
	startWait   = 5 * time.Second
)

// Relay holds everything people are sending.
type Relay struct {
	api  *webrtc.API
	mu   sync.Mutex
	sent map[string]*publication
}

type publication struct {
	pc      *webrtc.PeerConnection
	started chan struct{} // closed when the first packet arrives
	mu      sync.Mutex
	codec   webrtc.RTPCodecCapability
	sizes   map[string]*size
	viewers map[string]*viewer // nil once the video ended
}

type size struct {
	ssrc    webrtc.SSRC
	last    time.Time // latest packet
	asked   time.Time // latest key frame request
	waiting bool      // another request is scheduled
}

type viewer struct {
	pc       *webrtc.PeerConnection
	track    *webrtc.TrackLocalStaticRTP
	want     string
	getting  string
	seqShift uint16
	tsShift  uint32
	lastSeq  uint16
	lastTS   uint32
	lastAt   time.Time
}

// New makes an empty relay.
func New() (*Relay, error) {
	media := &webrtc.MediaEngine{}
	if err := media.RegisterDefaultCodecs(); err != nil {
		return nil, err
	}
	registry := &interceptor.Registry{}
	if err := webrtc.RegisterDefaultInterceptors(media, registry); err != nil {
		return nil, err
	}
	api := webrtc.NewAPI(webrtc.WithMediaEngine(media), webrtc.WithInterceptorRegistry(registry))
	return &Relay{api: api, sent: map[string]*publication{}}, nil
}

// Publish accepts what `id` sends. The answer contains all candidates.
func (r *Relay) Publish(id string, offer webrtc.SessionDescription) (webrtc.SessionDescription, error) {
	pc, err := r.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return webrtc.SessionDescription{}, err
	}
	p := &publication{pc: pc, started: make(chan struct{}), sizes: map[string]*size{}, viewers: map[string]*viewer{}}
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) { p.receive(track) })
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateFailed || state == webrtc.PeerConnectionStateClosed {
			go r.end(id, p)
		}
	})
	answer, err := reply(pc, offer, nil)
	if err != nil {
		_ = pc.Close()
		return answer, err
	}
	r.mu.Lock()
	old := r.sent[id]
	r.sent[id] = p
	r.mu.Unlock()
	if old != nil {
		old.close()
	}
	return answer, nil
}

// Watch sends what `publisher` sends to `id`, in the wanted size if the publisher provides it.
func (r *Relay) Watch(id, publisher, want string, offer webrtc.SessionDescription) (webrtc.SessionDescription, error) {
	r.mu.Lock()
	p := r.sent[publisher]
	r.mu.Unlock()
	if p == nil {
		return webrtc.SessionDescription{}, errors.New("nobody sends under this name")
	}
	select {
	case <-p.started:
	case <-time.After(startWait):
		return webrtc.SessionDescription{}, errors.New("nothing arrives from this person")
	}

	pc, err := r.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return webrtc.SessionDescription{}, err
	}
	track, err := webrtc.NewTrackLocalStaticRTP(p.codec, "media", publisher)
	if err != nil {
		_ = pc.Close()
		return webrtc.SessionDescription{}, err
	}
	v := &viewer{pc: pc, track: track, want: want}
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateConnected:
			p.refresh(v)
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			go p.drop(id, v)
		}
	})
	answer, err := reply(pc, offer, func() error {
		sender, err := pc.AddTrack(track)
		if err == nil {
			go p.listen(v, sender)
		}
		return err
	})
	if err != nil {
		_ = pc.Close()
		return answer, err
	}
	if !p.join(id, v) {
		_ = pc.Close()
		return answer, errors.New("this person stopped sending")
	}
	return answer, nil
}

// join adds a viewer, in place of an older connection under the same name.
func (p *publication) join(id string, v *viewer) bool {
	p.mu.Lock()
	if p.viewers == nil {
		p.mu.Unlock()
		return false
	}
	old := p.viewers[id]
	p.viewers[id] = v
	p.mu.Unlock()
	if old != nil {
		_ = old.pc.Close()
	}
	return true
}

// Leave ends everything `id` sends and watches.
func (r *Relay) Leave(id string) {
	r.mu.Lock()
	gone := r.sent[id]
	delete(r.sent, id)
	rest := make([]*publication, 0, len(r.sent))
	for _, p := range r.sent {
		rest = append(rest, p)
	}
	r.mu.Unlock()
	if gone != nil {
		gone.close()
	}
	for _, p := range rest {
		p.drop(id, nil)
	}
}

// Close ends everything.
func (r *Relay) Close() {
	r.mu.Lock()
	all := r.sent
	r.sent = map[string]*publication{}
	r.mu.Unlock()
	for _, p := range all {
		p.close()
	}
}

func (r *Relay) end(id string, p *publication) {
	r.mu.Lock()
	if r.sent[id] == p {
		delete(r.sent, id)
	}
	r.mu.Unlock()
	p.close()
}

func (p *publication) close() {
	p.mu.Lock()
	viewers := p.viewers
	p.viewers = nil
	p.mu.Unlock()
	_ = p.pc.Close()
	for _, v := range viewers {
		_ = v.pc.Close()
	}
}

// drop removes a viewer. With `only` set, a newer connection under the same name stays.
func (p *publication) drop(id string, only *viewer) {
	p.mu.Lock()
	v := p.viewers[id]
	if v == nil || (only != nil && v != only) {
		p.mu.Unlock()
		return
	}
	delete(p.viewers, id)
	p.mu.Unlock()
	_ = v.pc.Close()
}

func (p *publication) receive(track *webrtc.TrackRemote) {
	name := track.RID()
	p.mu.Lock()
	if p.sizes[name] != nil { // one connection carries one video or one voice
		p.mu.Unlock()
		return
	}
	p.sizes[name] = &size{ssrc: track.SSRC(), last: time.Now()}
	if len(p.sizes) == 1 {
		p.codec = track.Codec().RTPCodecCapability
		close(p.started)
	}
	p.mu.Unlock()
	for {
		packet, _, err := track.ReadRTP()
		if err != nil {
			return
		}
		p.pass(name, packet)
	}
}

func (p *publication) pass(name string, packet *rtp.Packet) {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := time.Now()
	p.sizes[name].last = now
	for _, v := range p.viewers {
		if v.getting != name || v.lastAt.IsZero() {
			current := p.sizes[v.getting]
			if name != v.want && current != nil && !v.lastAt.IsZero() && now.Sub(current.last) < quiet {
				continue
			}
			// shortcut: switches at once and asks for a key frame, switch on the key frame itself when sizes follow the connection (stage 4).
			p.align(v, packet, now)
			v.getting = name
			p.askKeyFrame(name)
		}
		out := *packet
		out.SequenceNumber += v.seqShift
		out.Timestamp += v.tsShift
		// Extension numbers were agreed with the sender, and mean something else to the viewer.
		out.Extension, out.Extensions = false, nil
		if v.lastAt.IsZero() || int16(out.SequenceNumber-v.lastSeq) > 0 {
			v.lastSeq, v.lastTS = out.SequenceNumber, out.Timestamp
		}
		v.lastAt = now
		_ = v.track.WriteRTP(&out)
	}
}

// align makes another size continue the numbers the viewer has already seen.
func (p *publication) align(v *viewer, packet *rtp.Packet, now time.Time) {
	if v.lastAt.IsZero() {
		return
	}
	passed := uint32(now.Sub(v.lastAt).Seconds() * float64(p.codec.ClockRate))
	v.seqShift = v.lastSeq + 1 - packet.SequenceNumber
	v.tsShift = v.lastTS + max(passed, 1) - packet.Timestamp
}

// listen passes a viewer's key frame requests on to the sender.
func (p *publication) listen(v *viewer, sender *webrtc.RTPSender) {
	for {
		packets, _, err := sender.ReadRTCP()
		if err != nil {
			return
		}
		for _, packet := range packets {
			switch packet.(type) {
			case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
				p.refresh(v)
			}
		}
	}
}

func (p *publication) refresh(v *viewer) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.askKeyFrame(v.getting)
}

// askKeyFrame needs p.mu. Requests that come too early are joined into one later request.
func (p *publication) askKeyFrame(name string) {
	s := p.sizes[name]
	if s == nil || s.waiting || p.codec.ClockRate != 90000 {
		return
	}
	if wait := keyFrameGap - time.Since(s.asked); wait > 0 {
		s.waiting = true
		time.AfterFunc(wait, func() {
			p.mu.Lock()
			defer p.mu.Unlock()
			s.waiting = false
			p.askKeyFrame(name)
		})
		return
	}
	s.asked = time.Now()
	request := []rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: uint32(s.ssrc)}}
	go func() { _ = p.pc.WriteRTCP(request) }()
}

// reply answers an offer once all candidates are known.
func reply(pc *webrtc.PeerConnection, offer webrtc.SessionDescription, add func() error) (webrtc.SessionDescription, error) {
	if err := pc.SetRemoteDescription(offer); err != nil {
		return webrtc.SessionDescription{}, err
	}
	if add != nil {
		if err := add(); err != nil {
			return webrtc.SessionDescription{}, err
		}
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		return webrtc.SessionDescription{}, err
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(answer); err != nil {
		return webrtc.SessionDescription{}, err
	}
	<-gathered
	return *pc.LocalDescription(), nil
}
