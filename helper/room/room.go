// Package room passes the cameras and the shared screen of one group call on to everyone in it, without decoding them.
package room

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
)

// The lines of every connection, in order. Lines 0 to 4 bring the cameras of others.
const (
	Cameras   = 5
	screenIn  = 5
	soundIn   = 6
	cameraOut = 7
	screenOut = 8
	soundOut  = 9
	lines     = 10
)

const (
	gatherWait = 2 * time.Second
	// How long to wait for more addresses once a public one is known.
	moreWait = 200 * time.Millisecond
	planGap  = 250 * time.Millisecond
)

// Room is one group's call.
type Room struct {
	mu      sync.Mutex
	people  map[string]*member
	lines   map[string][]string
	sharing string
	limit   int // bits per second, 0 for none
	limited bool
	tell    func(bool)
	over    chan struct{}
}

type member struct {
	pc      *webrtc.PeerConnection
	local   bool // the host's own window
	in      [Cameras + 2]*out
	sends   [3]*source // camera, screen, screen sound
	senders [Cameras + 2]*webrtc.RTPSender
	heard   heard
	link    *link
	sending int // bits per second
	resend  resend
}

// New opens an empty room. `limited` hears when the limit starts or stops lowering the quality.
func New(limited func(bool)) *Room {
	r := &Room{people: map[string]*member{}, lines: map[string][]string{}, tell: limited, over: make(chan struct{})}
	go r.keepPlanning()
	return r
}

// connection makes one person's connection.
func (m *member) connection(config webrtc.Configuration) (*webrtc.PeerConnection, error) {
	media := &webrtc.MediaEngine{}
	if err := media.RegisterDefaultCodecs(); err != nil {
		return nil, err
	}
	registry, err := m.resend.interceptors(media)
	if err != nil {
		return nil, err
	}
	settings := webrtc.SettingEngine{}
	settings.SetICETimeouts(5*time.Second, 10*time.Second, 2*time.Second)
	return webrtc.NewAPI(webrtc.WithMediaEngine(media), webrtc.WithInterceptorRegistry(registry), webrtc.WithSettingEngine(settings)).NewPeerConnection(config)
}

// Join connects someone. The answer contains all addresses. With `local` it needs no public one.
func (r *Room) Join(id string, offer webrtc.SessionDescription, local bool) (webrtc.SessionDescription, error) {
	config := webrtc.Configuration{}
	if !local {
		config.ICEServers = []webrtc.ICEServer{{URLs: []string{"stun:stun.cloudflare.com:3478"}}}
	}
	m := &member{local: local, link: newLink(time.Now())}
	if local {
		m.resend.set(1_000_000_000)
	}
	pc, err := m.connection(config)
	if err != nil {
		return webrtc.SessionDescription{}, err
	}
	m.pc, m.sends = pc, [3]*source{newSource(pc, videoClock), newSource(pc, videoClock), newSource(pc, 48000)}
	pc.OnTrack(func(track *webrtc.TrackRemote, receiver *webrtc.RTPReceiver) {
		if line := lineOf(pc, receiver); line >= cameraOut {
			m.sends[line-cameraOut].receive(track)
		}
	})
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateConnected:
			r.plan(0)
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			go r.drop(id, m)
		}
	})
	answer, err := m.answer(offer)
	if err != nil {
		_ = pc.Close()
		return answer, err
	}
	for line, sender := range m.senders {
		go r.listen(m, line, sender)
	}
	r.mu.Lock()
	select {
	case <-r.over:
		r.mu.Unlock()
		_ = pc.Close()
		return webrtc.SessionDescription{}, errors.New("the call is over")
	default:
	}
	old := r.people[id]
	r.people[id] = m
	r.mu.Unlock()
	if old != nil {
		_ = old.pc.Close()
	}
	r.plan(0)
	return answer, nil
}

// answer puts a track on every line that goes to this person.
func (m *member) answer(offer webrtc.SessionDescription) (webrtc.SessionDescription, error) {
	none := webrtc.SessionDescription{}
	if err := m.pc.SetRemoteDescription(offer); err != nil {
		return none, err
	}
	offered := m.pc.GetTransceivers()
	if len(offered) != lines {
		return none, errors.New("other lines than expected")
	}
	for line, transceiver := range offered {
		mime, kind := webrtc.MimeTypeH264, webrtc.RTPCodecTypeVideo
		if line == soundIn || line == soundOut {
			mime, kind = webrtc.MimeTypeOpus, webrtc.RTPCodecTypeAudio
		}
		if transceiver.Kind() != kind {
			return none, errors.New("other lines than expected")
		}
		if line >= cameraOut {
			continue
		}
		track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: mime}, fmt.Sprint("track", line), "room")
		if err != nil {
			return none, err
		}
		sender, err := m.pc.AddTrack(track)
		if err != nil {
			return none, err
		}
		if transceiver.Sender() != sender {
			return none, errors.New("other directions than expected")
		}
		m.in[line], m.senders[line] = &out{track: track, want: off, now: off}, sender
	}
	return describe(m.pc)
}

// describe answers as soon as the addresses are good enough. One without internet would take several seconds.
func describe(pc *webrtc.PeerConnection) (webrtc.SessionDescription, error) {
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		return answer, err
	}
	public, all := make(chan struct{}, 1), webrtc.GatheringCompletePromise(pc)
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c != nil && c.Typ == webrtc.ICECandidateTypeSrflx {
			select {
			case public <- struct{}{}:
			default:
			}
		}
	})
	if err := pc.SetLocalDescription(answer); err != nil {
		return answer, err
	}
	select {
	case <-all:
	case <-time.After(gatherWait):
	case <-public:
		select {
		case <-all:
		case <-time.After(moreWait):
		}
	}
	return *pc.LocalDescription(), nil
}

// Lines says whose camera this person gets on each line, "" for nobody. It also holds for a later connection.
func (r *Room) Lines(id string, whose []string) {
	r.mu.Lock()
	r.lines[id] = slices.Clone(whose[:min(len(whose), Cameras)])
	r.mu.Unlock()
	r.plan(0)
}

// Screen says who shares a screen, "" for nobody.
func (r *Room) Screen(id string) {
	r.mu.Lock()
	r.sharing = id
	r.mu.Unlock()
	r.plan(0)
}

// Leave ends everything this person sends and gets.
func (r *Room) Leave(id string) {
	r.mu.Lock()
	m := r.people[id]
	delete(r.lines, id)
	r.mu.Unlock()
	if m != nil {
		r.drop(id, m)
	}
}

// Close ends everything.
func (r *Room) Close() {
	r.mu.Lock()
	all := r.people
	r.people = map[string]*member{}
	select {
	case <-r.over:
	default:
		close(r.over)
	}
	r.mu.Unlock()
	for _, m := range all {
		_ = m.pc.Close()
	}
}

// drop removes a connection, unless the same person already has a newer one.
func (r *Room) drop(id string, m *member) {
	r.mu.Lock()
	if r.people[id] == m {
		delete(r.people, id)
	}
	r.mu.Unlock()
	_ = m.pc.Close()
	r.plan(0)
}

func (r *Room) keepPlanning() {
	tick := time.NewTicker(planGap)
	defer tick.Stop()
	for last := time.Now(); ; {
		select {
		case <-r.over:
			return
		case now := <-tick.C:
			r.plan(now.Sub(last))
			last = now
		}
	}
}

// Limit sets how many bits per second the host sends at most, 0 for no limit.
func (r *Room) Limit(bitsPerSecond int) {
	r.mu.Lock()
	r.limit = bitsPerSecond
	r.mu.Unlock()
	r.plan(0)
}

// plan decides what everyone gets. `passed` is the time since the last count, 0 when something changed in between.
func (r *Room) plan(passed time.Duration) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	type place struct {
		out  *out
		from *source
		low  string // the name of the size that `lowLevel` means
	}
	var wishes []wish
	places := map[*out]place{}
	carries := map[string]int{}
	// The same order every time, so that a limit does not favour someone else at every turn.
	for _, id := range slices.Sorted(maps.Keys(r.people)) {
		m := r.people[id]
		// A key frame sent before the viewer is connected would be lost.
		connected := m.pc.ConnectionState() == webrtc.PeerConnectionStateConnected
		if !m.local {
			carries[id] = m.link.allowed(now, m.sending)
		}
		for line, o := range m.in {
			from := r.sourceFor(id, line)
			if from == nil || !connected {
				o.show(from, off, false)
				continue
			}
			low, high, name := from.rates()
			if name == off {
				o.show(from, off, false)
				places[o] = place{o, from, off}
				continue
			}
			what := camera
			if line == screenIn {
				what = screen
			} else if line == soundIn {
				what = sound
			}
			wishes = append(wishes, wish{viewer: id, kind: what, low: low, high: high, had: o.level(name), calm: now.After(m.link.settled), out: o})
			places[o] = place{o, from, name}
		}
	}
	result, limited := share(wishes, carries, r.limit)
	for i, w := range wishes {
		p := places[w.out]
		full := result.levels[i] < w.had && now.Before(r.people[w.viewer].link.settled)
		p.out.show(p.from, [...]string{off, p.low, large}[result.levels[i]], full)
	}
	for id, m := range r.people {
		m.link.short, m.sending = result.short[id], result.bits[id]
		if !m.local {
			m.resend.set(m.sending)
		}
	}
	getting := map[*source][]*out{}
	for o, p := range places {
		getting[p.from] = append(getting[p.from], o)
	}
	for _, m := range r.people {
		for _, s := range m.sends {
			if passed > 0 {
				s.count(passed)
			}
			outs := getting[s]
			s.outs.Store(&outs)
		}
	}
	if limited != r.limited {
		r.limited = limited
		go r.tell(limited)
	}
}

// sourceFor needs r.mu.
func (r *Room) sourceFor(id string, line int) *source {
	whose, what := r.sharing, line-screenIn+1
	if line < Cameras {
		whose, what = "", 0
		if line < len(r.lines[id]) {
			whose = r.lines[id][line]
		}
	}
	if m := r.people[whose]; m != nil && whose != id {
		return m.sends[what]
	}
	return nil
}

// listen reads what a viewer reports about one line.
func (r *Room) listen(m *member, line int, sender *webrtc.RTPSender) {
	for {
		packets, _, err := sender.ReadRTCP()
		if err != nil {
			return
		}
		for _, packet := range packets {
			switch packet := packet.(type) {
			case *rtcp.ReceiverReport:
				r.hear(m, packet.Reports)
			case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
				o := m.in[line]
				o.mu.Lock()
				from, name := o.from, o.now
				o.mu.Unlock()
				if from != nil && name != off {
					from.askKeyFrame(name)
				}
			}
		}
	}
}

// heard adds up what a viewer reports, because one line alone carries too little to judge by.
type heard struct {
	since          time.Time
	lines          map[uint32]rtcp.ReceptionReport
	expected, lost uint32
	delay          time.Duration
}

func (r *Room) hear(m *member, reports []rtcp.ReceptionReport) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now, h := time.Now(), &m.heard
	if h.lines == nil {
		h.since, h.lines = now, map[uint32]rtcp.ReceptionReport{}
	}
	for _, report := range reports {
		if before, known := h.lines[report.SSRC]; known && report.LastSequenceNumber >= before.LastSequenceNumber && report.TotalLost >= before.TotalLost {
			h.expected += report.LastSequenceNumber - before.LastSequenceNumber
			h.lost += report.TotalLost - before.TotalLost
		}
		h.lines[report.SSRC] = report
		if report.LastSenderReport != 0 {
			// Both are in parts of 1/65536 s, as RFC 3550 describes.
			if d := clock32(now) - report.LastSenderReport - report.Delay; d < 1<<31 {
				// A full connection makes every report late. A single late one says nothing.
				if delay := time.Duration(d) * time.Second / 65536; h.delay == 0 || delay < h.delay {
					h.delay = delay
				}
			}
		}
	}
	share := 0.0
	if h.expected > 50 {
		share = float64(h.lost) / float64(h.expected)
	}
	// Every moment that a full connection gets too much makes it worse, because lost packets are sent again.
	if now.Sub(h.since) < time.Second && share < 4*lostTooMuch {
		return
	}
	m.link.report(now, share, h.delay)
	h.since, h.expected, h.lost, h.delay = now, 0, 0, 0
}

// clock32 is the time the way sender reports have it: the middle 32 bits of the NTP time.
func clock32(t time.Time) uint32 {
	const from1900 = 2208988800
	seconds := uint64(t.Unix()) + from1900
	part := uint64(t.Nanosecond()) << 32 / 1e9
	return uint32((seconds<<32 | part) >> 16)
}

func lineOf(pc *webrtc.PeerConnection, receiver *webrtc.RTPReceiver) int {
	return slices.IndexFunc(pc.GetTransceivers(), func(t *webrtc.RTPTransceiver) bool { return t.Receiver() == receiver })
}
