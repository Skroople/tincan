// Command video runs beside Tincan on the PC of a group's host and passes on cameras and the shared screen.
// Tincan tells it what to do with one JSON object per line, and it ends when Tincan closes the input.
package main

import (
	"bufio"
	"encoding/json"
	"io"
	"os"
	"sync"

	"github.com/Skroople/tincan/helper/room"
	"github.com/pion/webrtc/v4"
)

const longestLine = 1 << 20

type order struct {
	N     int       `json:"n"`
	Do    string    `json:"do"`
	Room  string    `json:"room"`
	ID    string    `json:"id"`
	SDP   string    `json:"sdp"`
	Local bool      `json:"local"`
	Lines []*string `json:"lines"`
	Mbps  int       `json:"mbps"`
}

type answer struct {
	N       int    `json:"n,omitempty"`
	SDP     string `json:"sdp,omitempty"`
	Error   string `json:"error,omitempty"`
	Room    string `json:"room,omitempty"`
	Limited *bool  `json:"limited,omitempty"`
}

func main() { serve(os.Stdin, os.Stdout) }

func serve(in io.Reader, out io.Writer) {
	var writing sync.Mutex
	say := func(a answer) {
		line, _ := json.Marshal(a)
		writing.Lock()
		defer writing.Unlock()
		_, _ = out.Write(append(line, '\n'))
	}
	rooms, limit := map[string]*room.Room{}, 0
	open := func(name string) (*room.Room, error) {
		if r := rooms[name]; r != nil {
			return r, nil
		}
		r, err := room.New(func(limited bool) { say(answer{Room: name, Limited: &limited}) })
		if err != nil {
			return nil, err
		}
		r.Limit(limit)
		rooms[name] = r
		return r, nil
	}
	defer func() {
		for _, r := range rooms {
			r.Close()
		}
	}()

	lines := bufio.NewScanner(in)
	lines.Buffer(nil, longestLine)
	for lines.Scan() {
		var o order
		if json.Unmarshal(lines.Bytes(), &o) != nil {
			continue
		}
		switch o.Do {
		case "limit":
			limit = o.Mbps * 1_000_000
			for _, r := range rooms {
				r.Limit(limit)
			}
			continue
		case "close":
			if r := rooms[o.Room]; r != nil {
				r.Close()
				delete(rooms, o.Room)
			}
			continue
		case "join", "lines", "screen", "leave":
		default:
			continue
		}
		r, err := open(o.Room)
		if err != nil {
			say(answer{N: o.N, Error: err.Error()})
			continue
		}
		switch o.Do {
		case "join":
			// Takes up to 2 seconds, and others must not wait for it.
			go func() {
				sdp, err := r.Join(o.ID, webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: o.SDP}, o.Local)
				if err != nil {
					say(answer{N: o.N, Error: err.Error()})
					return
				}
				say(answer{N: o.N, SDP: sdp.SDP})
			}()
		case "lines":
			whose := make([]string, len(o.Lines))
			for i, id := range o.Lines {
				if id != nil {
					whose[i] = *id
				}
			}
			r.Lines(o.ID, whose)
		case "screen":
			r.Screen(o.ID)
		case "leave":
			r.Leave(o.ID)
		}
	}
}
