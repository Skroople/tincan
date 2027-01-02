package main

import (
	"bufio"
	"encoding/json"
	"io"
	"testing"
	"time"

	"github.com/Skroople/tincan/helper/room"
	"github.com/pion/webrtc/v4"
)

func run(t *testing.T) (say func(string), answers *bufio.Scanner, hangUp func(), ended chan struct{}) {
	t.Helper()
	in, toIn := io.Pipe()
	fromOut, out := io.Pipe()
	ended = make(chan struct{})
	go func() { serve(in, out); close(ended) }()
	t.Cleanup(func() { _ = toIn.Close(); _ = fromOut.Close() })
	answers = bufio.NewScanner(fromOut)
	answers.Buffer(nil, 1<<20)
	return func(line string) { _, _ = io.WriteString(toIn, line+"\n") }, answers, func() { _ = toIn.Close() }, ended
}

func read(t *testing.T, answers *bufio.Scanner) (a answer) {
	t.Helper()
	if !answers.Scan() {
		t.Fatal("no answer")
	}
	if err := json.Unmarshal(answers.Bytes(), &a); err != nil {
		t.Fatal(err)
	}
	return a
}

func TestProgramEndsWhenInputCloses(t *testing.T) {
	_, _, hangUp, ended := run(t)
	hangUp()
	select {
	case <-ended:
	case <-time.After(2 * time.Second):
		t.Fatal("still running")
	}
}

func TestBadLineIsAnsweredWithAnError(t *testing.T) {
	say, answers, _, _ := run(t)
	say(`not json`)
	say(`{"do":"dance"}`)
	say(`{"n":7,"do":"join","room":"g","id":"ada","sdp":"nonsense"}`)
	if a := read(t, answers); a.N != 7 || a.Error == "" || a.SDP != "" {
		t.Fatalf("got %+v", a)
	}
}

func TestJoinIsAnswered(t *testing.T) {
	say, answers, _, _ := run(t)
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	for line := range room.Cameras + 5 {
		kind := webrtc.RTPCodecTypeVideo
		if line == 6 || line == 9 {
			kind = webrtc.RTPCodecTypeAudio
		}
		direction := webrtc.RTPTransceiverDirectionRecvonly
		if line > 6 {
			direction = webrtc.RTPTransceiverDirectionSendonly
		}
		if _, err := pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: direction}); err != nil {
			t.Fatal(err)
		}
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	line, _ := json.Marshal(order{N: 1, Do: "join", Room: "g", ID: "ada", SDP: offer.SDP, Local: true})
	say(string(line))
	if a := read(t, answers); a.N != 1 || a.SDP == "" {
		t.Fatalf("got %+v", a)
	}
}
