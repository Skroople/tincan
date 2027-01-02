package room

import (
	"math"
	"time"
)

const (
	startAllowed = 5_000_000
	leastAllowed = 400_000
	firstWait    = 5 * time.Second
	longestWait  = 60 * time.Second
	// A try that ends this soon after the last step up was one too many.
	tryTime = 10 * time.Second
	stepGap = 1500 * time.Millisecond
	// After giving less, what waits on the way still arrives late for a moment.
	settleTime = 3 * time.Second
	// More than this lost, or this much slower than at best, means that the connection gets more than it carries.
	lostTooMuch = 0.05
	heavyLoss   = 4 * lostTooMuch
	repairAfter = 500 * time.Millisecond
	slowerBy    = 100 * time.Millisecond
	bestFor     = 60 * time.Second
	// A report can still be about what was sent this long ago.
	reportAge = 2 * time.Second
)

// link judges how much one viewer's connection carries. It gives more step by step while that goes well, and less at
// once when it does not.
type link struct {
	allow    float64
	short    bool // something did not fit last time
	dark     bool // not even the small size of everything
	behind   bool
	badAt    time.Time // the latest report of trouble
	lost     float64   // the share that did not arrive when it fell behind
	settled  time.Time
	nextStep time.Time
	lastStep time.Time
	broken   time.Time // the latest heavy loss that is not repaired
	worked   float64   // what the viewer got before the last step up, 0 when that is no longer known to work
	// How long to wait before giving more, longer after each failed try: until a large size, and until a picture at all.
	waitLarge, waitSmall time.Duration
	tried                *time.Duration // which of them the last step was about
	fell                 time.Time
	again                bool    // it fell twice in a row
	most                 float64 // the most that the viewer got lately
	mostAt               time.Time
	best                 time.Duration // the lowest delay lately
	bestAt               time.Time
}

func newLink(now time.Time) *link {
	l := &link{allow: startAllowed, waitLarge: firstWait, waitSmall: firstWait, nextStep: now.Add(stepGap)}
	l.tried = &l.waitLarge
	return l
}

// report takes what the viewer says about the last second. A delay of 0 is unknown.
func (l *link) report(now time.Time, lost float64, delay time.Duration) {
	if delay > 0 && (l.best == 0 || delay < l.best || now.Sub(l.bestAt) > bestFor) {
		l.best, l.bestAt = delay, now
	}
	if lost > lostTooMuch || delay > l.best+slowerBy {
		l.behind, l.lost, l.badAt = true, lost, now
	}
	if lost > heavyLoss {
		l.broken = now
	}
}

// repair says once after heavy loss that the viewer needs a complete picture. Without it, a viewer waits 3 s before asking.
func (l *link) repair(now time.Time) bool {
	over := !l.broken.IsZero() && now.Sub(l.broken) > repairAfter
	if over {
		l.broken = time.Time{}
	}
	return over
}

// calm is false when the connection had trouble twice in a row.
func (l *link) calm(now time.Time) bool { return !l.again || now.After(l.settled) }

// got takes what the viewer was given: whether something did not fit, and whether a picture is missing.
func (l *link) got(now time.Time, short, dark bool) {
	switch {
	case dark && !l.dark && now.Before(l.settled):
		l.nextStep = now.Add(l.waitSmall)
	case dark && !l.dark:
		l.nextStep = earlier(l.nextStep, now.Add(l.waitSmall))
	case !dark && l.dark:
		// First see whether this much works.
		l.nextStep = now.Add(l.waitLarge)
	}
	l.short, l.dark = short, dark
}

func earlier(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// allowed returns the bits per second to stay under. `sending` is what the viewer got until now.
func (l *link) allowed(now time.Time, sending int) int {
	if float64(sending) >= l.most || now.Sub(l.mostAt) > reportAge {
		l.most, l.mostAt = float64(sending), now
	}
	if now.Sub(l.badAt) > reportAge {
		// This much arrives, whatever the guess was.
		l.allow = max(l.allow, float64(sending))
	}
	switch behind := l.behind; {
	case behind && now.After(l.settled):
		// A short burst of loss says little about how much fits, so it halves the guess at most.
		less := max(0.7*(1-l.lost), 0.5) * min(l.allow, l.most)
		if now.Sub(l.lastStep) < tryTime {
			if l.worked > 0 {
				less = min(l.worked, l.allow)
			}
			*l.tried = min(2**l.tried, longestWait)
		} else {
			l.waitLarge, l.waitSmall = firstWait, firstWait
		}
		l.allow, l.worked = max(less, leastAllowed), 0
		l.again, l.fell = now.Sub(l.fell) < settleTime+stepGap, now
		l.settled, l.nextStep = now.Add(settleTime), now.Add(l.waitLarge)
		if l.dark {
			l.nextStep = now.Add(l.waitSmall)
		}
	case l.short && now.After(l.nextStep):
		l.allow, l.worked = 1.5*l.allow, float64(sending)
		l.lastStep, l.nextStep, l.tried = now, now.Add(stepGap), &l.waitLarge
		if l.dark {
			l.tried = &l.waitSmall
		}
	}
	l.behind = false
	return int(l.allow)
}

type kind int

const (
	sound kind = iota
	screen
	camera
)

type level int

const (
	nothing level = iota
	lowLevel
	highLevel
)

// wish is one picture or sound that a viewer could get. `low` and `high` are bits per second, and `high` is 0 when
// there is only one size.
type wish struct {
	viewer    string
	kind      kind
	low, high int
	had       level
	calm      bool // this viewer's connection had no trouble lately
	out       *out
}

type given struct {
	levels []level         // one for each wish
	short  map[string]bool // viewers whose connection was too small for everything
	dark   map[string]bool // and even for a picture
	bits   map[string]int
}

// share decides what everyone gets. `links` has what each connection carries, and a viewer who is not in it, the host's
// own window, costs nothing. The result also says whether `limit` (0: none) took something away.
func share(wishes []wish, links map[string]int, limit int) (given, bool) {
	g := given{make([]level, len(wishes)), map[string]bool{}, map[string]bool{}, map[string]int{}}
	total, limited := 0, false
	give := func(k kind, to level) {
		for i, w := range wishes {
			cost := w.low
			if to == highLevel {
				cost = w.high - w.low
			}
			if w.kind != k || g.levels[i] != to-1 || to == highLevel && w.high == 0 {
				continue
			}
			carries, counts := links[w.viewer]
			if !counts {
				g.levels[i] = to
				continue
			}
			// What someone already gets may cost a little more than what is new, or the size would change all the time.
			used, all := float64(g.bits[w.viewer]+cost), float64(total+cost)
			most, mostInAll := float64(carries), 0.87*float64(limit)
			if w.had >= to {
				most, mostInAll = 1.15*most, float64(limit)
				// Only trouble takes the last picture away, and not at the first sign of it: a guess that was halved once
				// may be too low. If it is really too much, the next guess is lower still.
				if to == lowLevel && w.calm {
					most = math.Inf(1)
				} else if to == lowLevel {
					most = 2.25 * float64(carries)
				}
			}
			switch {
			case used > most:
				g.short[w.viewer] = true
				if to == lowLevel {
					g.dark[w.viewer] = true
				}
			case limit > 0 && all > mostInAll:
				limited = true
			default:
				g.levels[i] = to
				g.bits[w.viewer] += cost
				total += cost
			}
		}
	}
	give(sound, lowLevel)
	give(screen, lowLevel)
	give(camera, lowLevel)
	give(screen, highLevel)
	give(camera, highLevel)
	return g, limited
}
