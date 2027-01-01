package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Skroople/tincan/helper/relay"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

const largestOffer = 256 << 10

// serveRelay runs the relay as its own process, so its processor use can be read from outside.
func serveRelay(args []string) int {
	flags := flag.NewFlagSet("relay", flag.ExitOnError)
	port := flags.Int("port", 8899, "port on this PC")
	_ = flags.Parse(args)
	r, err := relay.New()
	if err != nil {
		fmt.Println(err)
		return 1
	}
	fmt.Println("relay ready")
	fmt.Println(http.ListenAndServe(fmt.Sprintf("127.0.0.1:%d", *port), serve(r)))
	return 1
}

// serve takes offers as JSON. The body type stays text/plain, so the test page needs no preflight request.
func serve(r *relay.Relay) http.Handler {
	answer := func(w http.ResponseWriter, req *http.Request, connect func(webrtc.SessionDescription) (webrtc.SessionDescription, error)) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		var offer webrtc.SessionDescription
		if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, largestOffer)).Decode(&offer); err != nil {
			status := http.StatusBadRequest
			if tooLarge := new(http.MaxBytesError); errors.As(err, &tooLarge) {
				status = http.StatusRequestEntityTooLarge
			}
			http.Error(w, err.Error(), status)
			return
		}
		reply, err := connect(offer)
		if err != nil {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		_ = json.NewEncoder(w).Encode(reply)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /publish", func(w http.ResponseWriter, req *http.Request) {
		answer(w, req, func(offer webrtc.SessionDescription) (webrtc.SessionDescription, error) {
			return r.Publish(req.URL.Query().Get("id"), offer)
		})
	})
	mux.HandleFunc("POST /watch", func(w http.ResponseWriter, req *http.Request) {
		answer(w, req, func(offer webrtc.SessionDescription) (webrtc.SessionDescription, error) {
			q := req.URL.Query()
			return r.Watch(q.Get("id"), q.Get("of"), q.Get("size"), offer)
		})
	})
	mux.HandleFunc("POST /leave", func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		r.Leave(req.URL.Query().Get("id"))
	})
	return mux
}

// ask connects `pc` to the relay.
func ask(pc *webrtc.PeerConnection, url string) error {
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		return err
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(offer); err != nil {
		return err
	}
	<-gathered
	body, err := json.Marshal(pc.LocalDescription())
	if err != nil {
		return err
	}
	response, err := http.Post(url, "text/plain", strings.NewReader(string(body)))
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		text, _ := io.ReadAll(response.Body)
		return errors.New(strings.TrimSpace(string(text)))
	}
	var answer webrtc.SessionDescription
	if err := json.NewDecoder(response.Body).Decode(&answer); err != nil {
		return err
	}
	return pc.SetRemoteDescription(answer)
}

// stream is made-up media with the packet sizes and rates of the real thing.
type stream struct {
	id, mime       string
	frames         int // a second
	packets, bytes int // packets in a frame, bytes in a packet
}

var (
	screen = stream{"screen", webrtc.MimeTypeH264, 60, 21, 1190} // 12 Mbps
	camera = stream{"camera", webrtc.MimeTypeH264, 30, 2, 1040}  // 0.5 Mbps
	voice  = stream{"voice", webrtc.MimeTypeOpus, 50, 1, 160}    // 64 kbps
	clock  = time.Now()                                          // shared by senders and viewers
)

// load sends one screen through the relay to several viewers and measures delay and loss.
func load(args []string) int {
	flags := flag.NewFlagSet("load", flag.ExitOnError)
	url := flags.String("url", "http://127.0.0.1:8899", "address of the relay")
	viewers := flags.Int("viewers", 5, "people who watch")
	seconds := flags.Int("seconds", 60, "length of the measurement")
	full := flags.Bool("full", false, "add a camera and a voice for everyone")
	_ = flags.Parse(args)

	m := &meter{}
	stop := make(chan struct{})
	var open []*webrtc.PeerConnection
	defer func() {
		for _, pc := range open {
			_ = pc.Close()
		}
	}()
	// Person 0 shares the screen and the others watch.
	sendTo := func(s stream, from int) error {
		id := fmt.Sprintf("%s-%d", s.id, from)
		pc, err := sendStream(*url, id, s, stop)
		if err != nil {
			return fmt.Errorf("%s: %w", id, err)
		}
		open = append(open, pc)
		for to := range *viewers + 1 {
			if to == from {
				continue
			}
			pc, err := receive(*url, fmt.Sprintf("person-%d", to), id, s, m)
			if err != nil {
				return fmt.Errorf("%s to %d: %w", id, to, err)
			}
			open = append(open, pc)
		}
		return nil
	}
	var err error
	if err = sendTo(screen, 0); err == nil && *full {
		for person := range *viewers + 1 {
			if err = errors.Join(sendTo(camera, person), sendTo(voice, person)); err != nil {
				break
			}
		}
	}
	if err != nil {
		close(stop)
		fmt.Println(err)
		return 1
	}
	time.Sleep(2 * time.Second)
	fmt.Printf("measuring %d connections\n", len(open))
	m.on.Store(true)
	time.Sleep(time.Duration(*seconds) * time.Second)
	close(stop)
	time.Sleep(500 * time.Millisecond)
	m.on.Store(false)

	m.mu.Lock()
	defer m.mu.Unlock()
	slices.Sort(m.delays)
	var got, lost uint64
	silent := 0
	for _, c := range m.counters {
		got, lost = got+c.got, lost+c.lost()
		if c.got == 0 {
			silent++
		}
	}
	fmt.Printf("delay ms: p50 %.2f, p95 %.2f, p99 %.2f\n", ms(percentile(m.delays, 0.50)), ms(percentile(m.delays, 0.95)), ms(percentile(m.delays, 0.99)))
	fmt.Printf("received %d, lost %d (%.3f%%), %.0f Mbps out of the relay, viewers without media: %d\n",
		got, lost, 100*float64(lost)/float64(max(got+lost, 1)), float64(m.bytes)*8/1e6/float64(*seconds), silent)
	if silent > 0 {
		return 1
	}
	return 0
}

func sendStream(url, id string, s stream, stop <-chan struct{}) (*webrtc.PeerConnection, error) {
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return nil, err
	}
	track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: s.mime}, "media", id)
	if err == nil {
		_, err = pc.AddTrack(track)
	}
	if err == nil {
		err = ask(pc, url+"/publish?id="+id)
	}
	if err != nil {
		_ = pc.Close()
		return nil, err
	}
	rate := uint32(90000)
	if s.mime == webrtc.MimeTypeOpus {
		rate = 48000
	}
	go func() {
		tick := time.NewTicker(time.Second / time.Duration(s.frames))
		defer tick.Stop()
		sequence := uint16(0)
		for frame := uint32(0); ; frame++ {
			select {
			case <-stop:
				return
			case <-tick.C:
			}
			for i := range s.packets {
				body := make([]byte, s.bytes)
				binary.BigEndian.PutUint64(body, uint64(time.Since(clock)))
				header := rtp.Header{Version: 2, Marker: i == s.packets-1, SequenceNumber: sequence, Timestamp: frame * rate / uint32(s.frames)}
				_ = track.WriteRTP(&rtp.Packet{Header: header, Payload: body})
				sequence++
			}
		}
	}()
	return pc, nil
}

func receive(url, id, of string, s stream, m *meter) (*webrtc.PeerConnection, error) {
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return nil, err
	}
	kind := webrtc.RTPCodecTypeVideo
	if s.mime == webrtc.MimeTypeOpus {
		kind = webrtc.RTPCodecTypeAudio
	}
	counted := m.viewer()
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for {
			packet, _, err := track.ReadRTP()
			if err != nil {
				return
			}
			m.add(counted, packet)
		}
	})
	_, err = pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly})
	if err == nil {
		err = ask(pc, url+"/watch?size=h&id="+id+"&of="+of)
	}
	if err != nil {
		_ = pc.Close()
		return nil, err
	}
	return pc, nil
}

type meter struct {
	on       atomic.Bool
	mu       sync.Mutex
	delays   []time.Duration
	bytes    uint64
	counters []*counter
}

func (m *meter) viewer() *counter {
	m.mu.Lock()
	defer m.mu.Unlock()
	c := &counter{}
	m.counters = append(m.counters, c)
	return c
}

func (m *meter) add(c *counter, packet *rtp.Packet) {
	arrived := time.Since(clock)
	if !m.on.Load() || len(packet.Payload) < 8 {
		return
	}
	delay := arrived - time.Duration(binary.BigEndian.Uint64(packet.Payload))
	m.mu.Lock()
	defer m.mu.Unlock()
	c.add(packet.SequenceNumber)
	m.delays = append(m.delays, delay)
	m.bytes += uint64(packet.MarshalSize())
}

// counter finds missing packets by their numbers, which start again after 65535.
type counter struct {
	got           uint64
	first, newest int64
}

func (c *counter) add(number uint16) {
	if c.got == 0 {
		c.first, c.newest = int64(number), int64(number)
	}
	c.got++
	c.newest = max(c.newest, c.newest+int64(int16(number-uint16(c.newest))))
}

func (c *counter) lost() uint64 {
	if c.got == 0 {
		return 0
	}
	return uint64(max(0, c.newest-c.first+1-int64(c.got)))
}

func percentile(sorted []time.Duration, p float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	return sorted[max(0, int(math.Ceil(p*float64(len(sorted))))-1)]
}

func ms(d time.Duration) float64 { return float64(d) / float64(time.Millisecond) }
