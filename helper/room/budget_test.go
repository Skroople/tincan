package room

import (
	"math/rand/v2"
	"testing"
	"time"

	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

const mega = 1_000_000

// line is a made-up connection that carries `carries` bits per second. Its delay grows when it gets more.
type line struct {
	link    *link
	carries int
	getting int
	behind  int // how many seconds it was behind
}

// second runs one second in which the viewer could use up to `wants`, in steps of a quarter like the room does.
// A wish is a size that costs this much on top of the ones before it.
func (l *line) second(now *time.Time, steps ...int) {
	if l.getting > l.carries {
		l.behind++
		l.link.report(*now, 0.2, 400*time.Millisecond)
	} else {
		l.link.report(*now, 0, 30*time.Millisecond)
	}
	for range 4 {
		*now = now.Add(250 * time.Millisecond)
		allowed, sum, short := l.link.allowed(*now, l.getting), 0, false
		for _, step := range steps {
			if sum+step > allowed {
				short = true
				break
			}
			sum += step
		}
		l.getting = sum
		l.link.got(*now, short, sum == 0)
	}
}

func TestGoodConnectionGetsTheLargeSizeSoon(t *testing.T) {
	now := time.Now()
	l := &line{link: newLink(now), carries: 100 * mega}
	for range 6 {
		l.second(&now, 3*mega, 9*mega)
	}
	if l.getting != 12*mega || l.behind > 0 {
		t.Fatalf("gets %d, behind for %d s", l.getting, l.behind)
	}
}

func TestSlowViewerGetsTheSmallSize(t *testing.T) {
	now := time.Now()
	l := &line{link: newLink(now), carries: 5 * mega}
	smallFor := 0
	for range 300 {
		l.second(&now, 3*mega, 9*mega)
		if l.getting == 3*mega {
			smallFor++
		}
	}
	if smallFor < 270 {
		t.Fatalf("small for %d of 300 s", smallFor)
	}
}

func TestTriesAgainLaterAndWaitsLongerEachTime(t *testing.T) {
	now := time.Now()
	l := &line{link: newLink(now), carries: 5 * mega}
	var tries []int
	before := 0
	for second := range 400 {
		l.second(&now, 3*mega, 9*mega)
		if l.getting > before && l.getting > 3*mega {
			tries = append(tries, second)
		}
		before = l.getting
	}
	if len(tries) < 3 || len(tries) > 12 {
		t.Fatalf("tried at %v", tries)
	}
	if first, last := tries[1]-tries[0], tries[len(tries)-1]-tries[len(tries)-2]; last < 2*first || last > 90 {
		t.Fatalf("tried at %v", tries)
	}
	// The connection gets better.
	l.carries = 100 * mega
	for range 90 {
		l.second(&now, 3*mega, 9*mega)
	}
	if l.getting != 12*mega {
		t.Fatalf("still gets %d", l.getting)
	}
}

func TestVerySlowViewerKeepsSomething(t *testing.T) {
	now := time.Now()
	l := &line{link: newLink(now), carries: mega / 2}
	for range 30 {
		l.second(&now, 350_000, 350_000, 3*mega)
	}
	if l.getting != 350_000 {
		t.Fatalf("gets %d", l.getting)
	}
}

func screenFor(viewer string) wish {
	return wish{viewer: viewer, kind: screen, low: 3 * mega, high: 12 * mega}
}

func TestOneSlowViewerChangesNobodyElse(t *testing.T) {
	got, limited := share([]wish{screenFor("ada"), screenFor("can"), screenFor("ece")}, map[string]int{"ada": 50 * mega, "can": 4 * mega, "ece": 50 * mega}, 0)
	want := []level{highLevel, lowLevel, highLevel}
	for i := range want {
		if got.levels[i] != want[i] {
			t.Fatalf("got %v, want %v", got.levels, want)
		}
	}
	if limited || !got.short["can"] || got.short["ada"] {
		t.Fatalf("limited %v, short %v", limited, got.short)
	}
}

func TestLimitIsSharedFairly(t *testing.T) {
	everyone := map[string]int{"ada": 50 * mega, "can": 50 * mega, "ece": 50 * mega}
	wishes := []wish{screenFor("ada"), screenFor("can"), screenFor("ece")}
	// Everyone gets the small size before anyone gets the large one.
	got, limited := share(wishes, everyone, 22*mega)
	if got.levels[0] != highLevel || got.levels[1] != lowLevel || got.levels[2] != lowLevel || !limited {
		t.Fatalf("got %v, limited %v", got.levels, limited)
	}
	if got, limited := share(wishes, everyone, 0); got.levels[2] != highLevel || limited {
		t.Fatalf("without a limit: %v, limited %v", got.levels, limited)
	}
	if got, limited := share(wishes, everyone, 100*mega); got.levels[2] != highLevel || limited {
		t.Fatalf("with a high limit: %v, limited %v", got.levels, limited)
	}
}

func TestHostsOwnWindowIsFree(t *testing.T) {
	got, limited := share([]wish{screenFor("host"), screenFor("ada")}, map[string]int{"ada": 50 * mega}, 15*mega)
	if got.levels[0] != highLevel || got.levels[1] != highLevel || limited {
		t.Fatalf("got %v, limited %v", got.levels, limited)
	}
}

func TestCamerasGoBeforeTheScreen(t *testing.T) {
	camera := wish{viewer: "ada", kind: camera, low: 350_000, high: 1_500_000}
	got, _ := share([]wish{camera, camera, screenFor("ada"), {viewer: "ada", kind: sound, low: 200_000}}, map[string]int{"ada": 3_600_000}, 0)
	if got.levels[3] != lowLevel || got.levels[2] != lowLevel || got.levels[0] != lowLevel || got.levels[1] != nothing {
		t.Fatalf("got %v", got.levels)
	}
}

func TestSizeDoesNotFlicker(t *testing.T) {
	had := screenFor("ada")
	had.had = highLevel
	if got, _ := share([]wish{had}, map[string]int{"ada": 11 * mega}, 0); got.levels[0] != highLevel {
		t.Fatal("a little more than allowed already changed the size")
	}
	if got, _ := share([]wish{screenFor("ada")}, map[string]int{"ada": 11 * mega}, 0); got.levels[0] != lowLevel {
		t.Fatal("went up without room for it")
	}
}

// What a viewer says in one second about two lines, with these delays.
func heardDelays(t *testing.T, delays ...time.Duration) *link {
	t.Helper()
	m := &member{link: newLink(time.Now())}
	m.link.best, m.link.bestAt = 8*time.Millisecond, time.Now()
	for i, delay := range delays {
		if i == len(delays)-1 {
			m.heard.since = time.Now().Add(-time.Second)
		}
		(&Room{}).hear(m, []rtcp.ReceptionReport{{SSRC: uint32(i), LastSenderReport: clock32(time.Now().Add(-delay))}})
	}
	return m.link
}

func TestFullConnectionIsNoticedBeforePacketsAreLost(t *testing.T) {
	if !heardDelays(t, 205*time.Millisecond, 190*time.Millisecond).behind {
		t.Fatal("everything comes 180 ms later than at best, and nothing happened")
	}
}

func TestOneLateReportIsNoFullConnection(t *testing.T) {
	if heardDelays(t, 12*time.Millisecond, 450*time.Millisecond).behind {
		t.Fatal("one late report made the picture small")
	}
}

func TestFullConnectionGetsNoMoreOfTheLargeSize(t *testing.T) {
	for _, full := range []bool{false, true} {
		track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264}, "a", "b")
		check(t, err)
		pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
		check(t, err)
		defer pc.Close()
		from, now := newSource(pc, videoClock), time.Now()
		from.sizes[small] = &size{}
		o := &out{track: track, from: from, want: large, now: large}
		o.show(from, small, full)
		// What waits on the way would push the key frame out.
		if asked := !from.sizes[small].asked.IsZero(); asked == full {
			t.Fatalf("full: %v, and a key frame was asked for: %v", full, asked)
		}
		o.write(from, large, &rtp.Packet{}, false, now)
		if sent := !o.lastAt.IsZero(); sent == full {
			t.Fatalf("full: %v, and the large size was still sent: %v", full, sent)
		}
		o.write(from, small, &rtp.Packet{}, true, now)
		if o.now != small {
			t.Fatalf("full: %v, and the small size did not start", full)
		}
	}
}

func TestHeavyLossCountsAtOnce(t *testing.T) {
	for _, lost := range []uint32{2, 40} {
		m := &member{link: newLink(time.Now())}
		for _, report := range []rtcp.ReceptionReport{{SSRC: 1}, {SSRC: 1, LastSequenceNumber: 100, TotalLost: lost}} {
			(&Room{}).hear(m, []rtcp.ReceptionReport{report})
		}
		if m.link.behind != (lost == 40) {
			t.Fatalf("%d of 100 packets were lost in a moment, and behind is %v", lost, m.link.behind)
		}
	}
}

func TestFailedTryGoesBackToWhatWorked(t *testing.T) {
	now := time.Now()
	l := newLink(now)
	l.short = true
	l.allow = 9 * mega
	now = now.Add(2 * stepGap)
	l.allowed(now, 3*mega)
	now = now.Add(time.Second)
	l.report(now, 0.75, 300*time.Millisecond)
	if allow := l.allowed(now, 12*mega); allow != 3*mega {
		t.Fatalf("3 Mbps worked before the try, and the guess is %d", allow)
	}
}

func TestOneBadMomentHalvesTheGuessAtMost(t *testing.T) {
	now := time.Now()
	l := newLink(now)
	l.report(now, 0.9, 300*time.Millisecond)
	if allow := l.allowed(now, 3*mega); allow != 1.5*mega {
		t.Fatalf("the guess went from 3 Mbps to %d", allow)
	}
}

func TestSmallPictureDoesNotVanishOverAGuess(t *testing.T) {
	for _, c := range []struct {
		had     level
		carries int
		calm    bool
		want    level
	}{
		{lowLevel, 1.8 * mega, false, lowLevel}, {lowLevel, 1.4 * mega, false, lowLevel}, {lowLevel, 1.3 * mega, false, nothing},
		// Without trouble, an old guess does not count.
		{lowLevel, 1.3 * mega, true, lowLevel}, {nothing, 1.8 * mega, true, nothing},
	} {
		wishes := []wish{{viewer: "a", kind: screen, low: 3 * mega, high: 12 * mega, had: c.had, calm: c.calm}}
		if got, _ := share(wishes, map[string]int{"a": c.carries}, 0); got.levels[0] != c.want {
			t.Errorf("had %d and carries %d: got %d, not %d", c.had, c.carries, got.levels[0], c.want)
		}
	}
}

func TestLossOfTheLargeSizeIsNotBlamedOnTheSmallOne(t *testing.T) {
	now := time.Now()
	l := newLink(now)
	l.allowed(now, 6*mega)
	// The large size grew too big, so the viewer gets the small one since a moment ago.
	now = now.Add(planGap)
	l.allowed(now, 2*mega)
	l.report(now, 0.3, 300*time.Millisecond)
	if allow := l.allowed(now, 2*mega); allow != 3*mega {
		t.Fatalf("the guess went from 6 Mbps to %d", allow)
	}
	// Loss later on is about the small one.
	now = now.Add(settleTime + time.Second)
	l.allowed(now, 2*mega)
	l.report(now, 0.9, 300*time.Millisecond)
	if allow := l.allowed(now, 2*mega); allow != 1*mega {
		t.Fatalf("the guess went to %d", allow)
	}
}

func TestHeavyLossIsRepairedWhenItIsOver(t *testing.T) {
	start := time.Now()
	after := func(ms int) time.Time { return start.Add(time.Duration(ms) * time.Millisecond) }
	l := newLink(start)
	l.report(start, 0.1, 0)
	if l.repair(after(900)) {
		t.Error("a little loss is repaired by sending again")
	}
	l.report(after(1000), 0.5, 0)
	l.report(after(1300), 0.5, 0)
	for _, c := range []struct {
		ms   int
		want bool
	}{{1600, false}, {1850, true}, {2100, false}} {
		if got := l.repair(after(c.ms)); got != c.want {
			t.Errorf("after %d ms: %v", c.ms, got)
		}
	}
}

// watch simulates ten minutes of a shared screen whose sizes need about 2.5 and 12 Mbps with peaks, next to voices, on a
// connection that carries `carries` and has a short burst of loss twice a minute. It returns for how long there was no
// picture, and for how long the connection got more than it carries.
func watch(carries int) (dark, over time.Duration) {
	random := rand.New(rand.NewPCG(1, 2))
	now := time.Now()
	l, had, sending := newLink(now), nothing, 0
	for tick := range 2400 {
		now = now.Add(planGap)
		if sending > carries {
			over += planGap
			l.report(now, 1-float64(carries)/float64(sending), 300*time.Millisecond)
		} else if random.IntN(120) == 0 {
			l.report(now, 0.3, 30*time.Millisecond)
		} else if tick%4 == 0 {
			l.report(now, 0, 30*time.Millisecond)
		}
		allow := l.allowed(now, sending)
		peak := 0.8 + 0.6*random.Float64()
		got, _ := share([]wish{
			{viewer: "a", kind: sound, low: mega / 5, had: lowLevel, calm: l.calm(now)},
			{viewer: "a", kind: screen, low: int(2.5 * mega * peak), high: int(12 * mega * peak), had: had, calm: l.calm(now)},
		}, map[string]int{"a": allow}, 0)
		had, sending = got.levels[1], got.bits["a"]
		l.got(now, got.short["a"], got.dark["a"])
		if had == nothing {
			dark += planGap
		}
	}
	return dark, over
}

func TestConnectionForTheSmallSizeKeepsItsPicture(t *testing.T) {
	if dark, over := watch(4 * mega); dark > 10*time.Second || over > 10*time.Second {
		t.Errorf("without a picture for %v, and too much for %v", dark, over)
	}
}

func TestConnectionBelowTheSmallSizeIsMostlyLeftToTheVoices(t *testing.T) {
	if dark, over := watch(mega); over > 90*time.Second {
		t.Errorf("without a picture for %v, and too much for %v", dark, over)
	}
}

func TestSmallSizeDoesNotWaitLikeTheLargeOne(t *testing.T) {
	now := time.Now()
	l := newLink(now)
	// Tries of the large size failed.
	l.waitLarge, l.tried, l.lastStep = 20*time.Second, &l.waitLarge, now
	for range 2 {
		now = now.Add(settleTime + planGap)
		l.report(now, 0.9, 0)
		l.allowed(now, 3*mega)
	}
	l.got(now, true, true)
	before := l.allow
	if l.allowed(now.Add(firstWait+planGap), 0); l.allow <= before {
		t.Fatal("the small size has to wait for as long as the large one")
	}
}
