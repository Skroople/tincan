package room

import (
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

func TestResendsDoNotFillTheConnection(t *testing.T) {
	r := &resend{}
	r.set(2_000_000)
	registry, err := r.interceptors(&webrtc.MediaEngine{})
	check(t, err)
	chain, err := registry.Build("")
	check(t, err)
	defer chain.Close()
	var bytes atomic.Int64
	info := &interceptor.StreamInfo{SSRC: 1, RTCPFeedback: []interceptor.RTCPFeedback{{Type: "nack"}}}
	out := chain.BindLocalStream(info, interceptor.RTPWriterFunc(func(h *rtp.Header, body []byte, _ interceptor.Attributes) (int, error) {
		bytes.Add(int64(len(body)))
		return len(body), nil
	}))
	for i := range 900 {
		_, err := out.Write(&rtp.Header{Version: 2, SSRC: 1, SequenceNumber: uint16(i)}, make([]byte, 1200), interceptor.Attributes{})
		check(t, err)
	}
	bytes.Store(0)
	all := make([]uint16, 900)
	for i := range all {
		all[i] = uint16(i)
	}
	lost, err := (&rtcp.TransportLayerNack{MediaSSRC: 1, Nacks: rtcp.NackPairsFromSequenceNumbers(all)}).Marshal()
	check(t, err)
	in := chain.BindRTCPReader(interceptor.RTCPReaderFunc(func(b []byte, a interceptor.Attributes) (int, interceptor.Attributes, error) {
		return copy(b, lost), a, nil
	}))
	_, _, err = in.Read(make([]byte, 4000), interceptor.Attributes{})
	check(t, err)
	time.Sleep(300 * time.Millisecond)
	// Half a second's worth.
	if sent := bytes.Load(); sent == 0 || sent > 25_000 {
		t.Fatalf("%d bytes were sent again at once", sent)
	}
}
