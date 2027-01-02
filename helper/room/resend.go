package room

import (
	"sync/atomic"

	"github.com/pion/interceptor"
	"github.com/pion/interceptor/pkg/cc"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
)

const leastResend = 300_000

// resend limits how many bits per second one viewer gets again. A viewer whose connection is full asks for everything
// that was lost, and sending all of it keeps the connection full. The library asks for this limit as if it were an
// estimate of the connection.
type resend struct{ most atomic.Int64 }

func (r *resend) set(sending int) { r.most.Store(int64(max(sending/5, leastResend))) }

func (r *resend) GetTargetBitrate() int { return max(int(r.most.Load()), leastResend) }

func (r *resend) AddStream(_ *interceptor.StreamInfo, w interceptor.RTPWriter) interceptor.RTPWriter {
	return w
}
func (r *resend) WriteRTCP([]rtcp.Packet, interceptor.Attributes) error { return nil }
func (r *resend) OnTargetBitrateChange(func(int))                       {}
func (r *resend) GetStats() map[string]any                              { return nil }
func (r *resend) Close() error                                          { return nil }

// interceptors has the library's defaults and this limit, which must come first.
func (r *resend) interceptors(media *webrtc.MediaEngine) (*interceptor.Registry, error) {
	limit, err := cc.NewInterceptor(func() (cc.BandwidthEstimator, error) { return r, nil })
	if err != nil {
		return nil, err
	}
	registry := &interceptor.Registry{}
	registry.Add(limit)
	return registry, webrtc.RegisterDefaultInterceptors(media, registry)
}
