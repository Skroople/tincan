package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Skroople/tincan/helper/relay"
	"github.com/pion/webrtc/v4"
)

func TestRelayServer(t *testing.T) {
	r, err := relay.New()
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	server := httptest.NewServer(serve(r))
	defer server.Close()

	wrong, err := http.Get(server.URL + "/publish?id=ada")
	if err != nil || wrong.StatusCode != http.StatusMethodNotAllowed {
		t.Fatal("GET:", wrong.StatusCode, err)
	}
	large, err := http.Post(server.URL+"/publish?id=ada", "text/plain", strings.NewReader(`"`+strings.Repeat("x", 256<<10)))
	if err != nil || large.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatal("large body:", large.StatusCode, err)
	}

	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	if _, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo); err != nil {
		t.Fatal(err)
	}
	if err := ask(pc, server.URL+"/publish?id=ada"); err != nil {
		t.Fatal(err)
	}
	if pc.RemoteDescription() == nil {
		t.Fatal("no answer")
	}
	if err := ask(pc, server.URL+"/watch?id=can&of=nobody&size=h"); err == nil {
		t.Fatal("expected an error for an unknown publisher")
	}
}

func TestPercentile(t *testing.T) {
	d := make([]time.Duration, 100)
	for i := range d {
		d[i] = time.Duration(i+1) * time.Millisecond
	}
	if got := percentile(d, 0.95); got != 95*time.Millisecond {
		t.Fatal(got)
	}
	if got := percentile(nil, 0.95); got != 0 {
		t.Fatal(got)
	}
}

func TestLostCountsGapsAcrossSequenceWrap(t *testing.T) {
	c := counter{}
	for _, n := range []uint16{65534, 65535, 0, 2} {
		c.add(n)
	}
	if c.lost() != 1 || c.got != 4 {
		t.Fatal(c.lost(), c.got)
	}
}

func TestLatePacketsAreNotLost(t *testing.T) {
	c := counter{}
	for _, n := range []uint16{1, 3, 2, 4} {
		c.add(n)
	}
	if c.lost() != 0 {
		t.Fatal(c.lost())
	}
}
