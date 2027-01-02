package room

import (
	"testing"
	"time"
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
		l.getting, l.link.short = sum, short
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
