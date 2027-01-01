# Hosted Groups, Stage 1: Tests First. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Answer the five questions that could change the hosted groups design, with measured numbers, before any group feature is built.

**Architecture:** A Go module in `helper/` holds a small relay that passes video on without re-encoding it. Stages 3 and 4 build on that relay. Beside it, a `probe` command runs the measurements. Real encoding is tested with an Electron page, because Tincan encodes the same way. A throwaway Worker measures keep-alive.

**Tech Stack:** Go 1.27.5, Pion `webrtc/v4` v4.2.32, Electron 45, Cloudflare Workers, Node.

**Spec:** `docs/superpowers/specs/2027-01-01-hosted-groups-design.md`, section "Test first".

## Global Constraints

- Nothing in this stage reaches users: no change under `src/`, `server/src/` or `electron-builder.yml`, and no release.
- The relay never decodes or re-encodes media. No cgo: everything builds with `CGO_ENABLED=0`.
- Control ports listen on `127.0.0.1` only.
- STUN server: `stun:stun.cloudflare.com:3478`, the one Tincan uses. The second one, `stun:stun.l.google.com:19302`, is only for comparing router behaviour.
- Bitrates from the app: 1080p60 is 12 Mbps, camera small size is 0.5 Mbps, voice is 64 kbps.
- No IP address, router name or Wi-Fi name goes into the results file or a commit. The repository is public.
- Measurement scripts finish in about a minute each. The one exception is keep-alive, which runs for 30 minutes in the background.
- Installing Go and deploying the test Worker each need the user's permission.

## Pass marks

| Test | Pass | If it fails |
|---|---|---|
| 1. Routers | 10 of 10 tries connect within 10 s, and one connection lasts 60 s | Hosting needs a relay or router setup. The design goes back to the user. |
| 2. Host load | Relay uses at most 10% of the processor, p95 added delay at most 5 ms, at most 0.1% lost, and the 3D page loses at most 5% of its frame rate | Lower the group limit for sharing to 1080p30, then measure again. |
| 3. Two sizes | Both sizes encoded by the graphics card, large size at 55 fps or more | Try two separate tracks. If that fails too, send one size and lower it for everyone. |
| 4. Firewall | Test 1 still passes after **Cancel** in the Windows warning, or no warning appears | Setup has to add a firewall rule, which needs an administrator. The design goes back to the user. |
| 5. Keep-alive | A socket with a ping every 300 s or slower stays open for 30 minutes | Use the longest interval that holds, and put the number of hosts it allows in the design. |

## Review Focus

1. A network that gives each destination a different port: `probe route` reports it in words and exits with code 2, instead of hanging.
2. Extra adapters from VPNs or virtual machines: only the two chosen addresses are used.
3. A viewer that joins while someone is already sharing: gets a picture within 1 second, not at the next natural key frame.
4. A viewer that vanishes without saying goodbye: the others lose nothing.
5. A sender that provides only one of the two sizes: viewers who asked for the other still get a picture.

## Files

| File | Responsibility |
|---|---|
| `helper/go.mod` | Module `github.com/Skroople/tincan/helper` |
| `helper/relay/relay.go` | Takes one published video per person and passes it to viewers |
| `helper/relay/relay_test.go` | Relay behaviour, with Pion clients on loopback |
| `helper/cmd/probe/main.go` | Picks the subcommand: `route`, `relay`, `load` |
| `helper/cmd/probe/route.go` | Test 1 |
| `helper/cmd/probe/route_test.go` | Candidate filtering and the port comparison |
| `helper/cmd/probe/load.go` | `relay` serves the relay over HTTP, `load` measures it |
| `helper/cmd/probe/load_test.go` | Percentiles and loss counting |
| `helper/probe/encode.cjs`, `helper/probe/encode.html` | Test 3, and the 3D page for test 2 |
| `helper/probe/keepalive/` | `worker.js`, `wrangler.jsonc`, `run.mjs` for test 5 |
| `docs/superpowers/results/2027-01-01-hosted-groups-stage-1.md` | The measured numbers and what they decide |

---

### Task 1: Connecting through real routers

**Files:** Create `helper/go.mod`, `helper/cmd/probe/main.go`, `helper/cmd/probe/route.go`, `helper/cmd/probe/route_test.go`. Modify `.gitignore`.

**Interfaces:**
- Produces: `probe route --a <address> --b <address> [--tries 10] [--hold 60s]`. Exit code 0 is a pass, 1 a failure, 2 a network that changes ports.
- Produces: `onlyPublic(sdp string) string`, `portsDiffer(first, second netip.AddrPort) bool`.

- [ ] **Step 1: Install Go, with the user's permission**

Run: `winget install --id GoLang.Go --version 1.27.5`
Expected: `go version` in a new terminal prints `go1.27.5 windows/amd64`.

- [ ] **Step 2: Write the failing tests**

```go
func TestOnlyPublicDropsHomeAddresses(t *testing.T) {
	in := "a=mid:0\r\na=candidate:1 1 udp 2130706431 192.168.1.5 5000 typ host\r\n" +
		"a=candidate:2 1 udp 1694498815 203.0.113.9 6000 typ srflx raddr 0.0.0.0 rport 5000\r\n"
	got := onlyPublic(in)
	if strings.Contains(got, "typ host") || !strings.Contains(got, "typ srflx") || !strings.Contains(got, "a=mid:0") {
		t.Fatal(got)
	}
}

func TestPortsDiffer(t *testing.T) {
	a, b := netip.MustParseAddrPort("203.0.113.9:6000"), netip.MustParseAddrPort("203.0.113.9:6001")
	if portsDiffer(a, a) || !portsDiffer(a, b) { t.Fatal("wrong comparison") }
}
```

- [ ] **Step 3: Run them**

Run from `helper/`: `go test ./cmd/probe`
Expected: FAIL, `undefined: onlyPublic`.

- [ ] **Step 4: Implement `route.go`**

Both ends run in one process, each a `webrtc.PeerConnection` with its own `SettingEngine`. `SetIPFilter` keeps only that end's address, which also ties Pion's STUN socket to that adapter. Pass both descriptions through `onlyPublic`, so the ends cannot meet inside the PC. Before the tries:

- ask both STUN servers from one socket per adapter, and compare the answers with `portsDiffer`;
- stop with a clear message if both ends have the same public address, because that is one network and not two.

Each try opens a data channel, then sends 100 numbered messages and waits for the echoes. Print one line per try: connected or not, seconds, candidate types of the chosen pair, median round trip. The last connection stays open for `--hold`, with one message a second. Print no IP addresses.

- [ ] **Step 5: Run the tests**

Run: `go vet ./... && go test ./...`
Expected: PASS.

- [ ] **Step 6: Check the guard with one network**

Run: `go run ./cmd/probe route --a <Ethernet address> --b <Ethernet address>`
Expected: `Both ends use the same network`, exit code 1.

- [ ] **Step 7: Measure with two networks**

The user turns on a phone hotspot with Wi-Fi off on the phone, and connects this PC's Wi-Fi to it. Ethernet stays plugged in.
Run: `go run ./cmd/probe route --a <Ethernet address> --b <Wi-Fi address>`
Expected for a pass: `10 of 10`, then `held 60 s`.

- [ ] **Step 8: Write the numbers into the results file and commit**

Add `helper/bin/` to `.gitignore`. Commit message: `Measure whether two home networks connect directly`.

If this test fails, stop here and take the result to the user. The other tasks depend on hosting being possible.

### Task 2: The relay

**Files:** Create `helper/relay/relay.go`, `helper/relay/relay_test.go`.

**Interfaces:**
- Produces:

```go
func New() *Relay
func (r *Relay) Publish(id string, offer webrtc.SessionDescription) (webrtc.SessionDescription, error)
func (r *Relay) Watch(id, publisher, size string, offer webrtc.SessionDescription) (webrtc.SessionDescription, error)
func (r *Relay) Leave(id string)
func (r *Relay) Close()
```

`size` is the RID, `h` for large and `l` for small. Answers contain all candidates, so there is no trickle.

- [ ] **Step 1: Write the failing tests**

Use real Pion clients on loopback. The helper `publish(t, r, id, rids...)` sends 1,000-byte packets, 200 a second per size, whose payload starts with the size's letter. `watch(t, r, id, publisher, size)` returns a channel of received packets.

| Test | Assertion |
|---|---|
| `TestPassesPacketsUnchanged` | 500 consecutive payloads arrive byte for byte the same |
| `TestViewerGetsTheSizeItAskedFor` | viewer of `l` receives only payloads that start with `l` |
| `TestLateViewerAsksForAKeyFrame` | the publisher receives a PLI within 1 s of the second viewer joining |
| `TestVanishedViewerDoesNotHurtOthers` | close one viewer's socket without `Leave`; the other misses 0 of the next 500 packets |
| `TestMissingSizeFallsBack` | the publisher sends only `h`; a viewer of `l` receives `h` within 1 s |
| `TestLeaveEndsTheVideo` | after `Leave(publisher)`, the viewer's track ends within 2 s |

- [ ] **Step 2: Run them**

Run: `go test ./relay`
Expected: FAIL, `undefined: New`.

- [ ] **Step 3: Implement `relay.go`**

One `TrackLocalStaticRTP` per publisher and size, as in Pion's `simulcast` example, with the RID header extensions and the default interceptors registered (NACK, TWCC). `Watch` sends a PLI to the publisher. Pass PLI and FIR from viewers on to the publisher, at most one every 500 ms per size.

- [ ] **Step 4: Run the tests 10 times**

Run: `go test -count=10 ./relay`
Expected: PASS every time.

- [ ] **Step 5: Commit**

Commit message: `Add a relay that passes video on without re-encoding it`.

### Task 3: Two sizes at once in hardware

**Files:** Create `helper/cmd/probe/load.go` (the `relay` command), `helper/probe/encode.cjs`, `helper/probe/encode.html`.

**Interfaces:**
- Consumes: `relay.New`, `Publish`, `Watch`.
- Produces: `probe relay --port 8899`, listening on `127.0.0.1`. `POST /publish?id=`, `POST /watch?id=&of=&size=`, `POST /leave?id=`, each with and returning `{type, sdp}`. `GET /stats` returns `{"cpuSeconds": number}` for the relay's own process.
- Produces: `npx electron helper/probe/encode.cjs <simulcast|tracks|scene> [seconds]`.

- [ ] **Step 1: Serve the relay over HTTP**

Allow any origin, because the page opens from a file. Reject request bodies over 256 KB. Test with `httptest`: a wrong method gives 405, a body of 256 KB + 1 gives 413, and a real offer gives an answer.
Run: `go test ./cmd/probe`, expected PASS.

- [ ] **Step 2: Write the encoding page**

It captures a moving 1920x1080 canvas at 60 fps and sends it for 20 seconds per codec, for `video/H265`, `video/H264` and `video/VP9`:

- `simulcast`: one track, `sendEncodings` `[{rid:'h', maxBitrate:12e6, maxFramerate:60}, {rid:'l', scaleResolutionDownBy:1.5, maxBitrate:3e6, maxFramerate:30}]`;
- `tracks`: two cloned tracks with the same two settings.

A second connection watches each size through the relay, so the numbers include decoding on the far side. Every second, read `getStats()` and print per size: `encoderImplementation`, `powerEfficientEncoder`, width, height, fps, Mbps, `qualityLimitationReason`, and the fps the viewer decodes.

- [ ] **Step 3: Measure**

Run in parallel with nothing else: `npx electron helper/probe/encode.cjs simulcast`, then `tracks`. Sample the graphics card with `nvidia-smi dmon -s u -c 20` during each.
Expected for a pass: at least one codec where both sizes show `powerEfficientEncoder: true` and the large one holds 55 fps or more.

- [ ] **Step 4: Write the table into the results file and commit**

Name the codec and the way of sending that groups will use. Commit message: `Measure sending two video sizes from the graphics card`.

### Task 4: Load on the host

**Files:** Modify `helper/cmd/probe/load.go`. Create `helper/cmd/probe/load_test.go`.

**Interfaces:**
- Consumes: the HTTP interface from Task 3 and `encode.cjs scene`.
- Produces: `probe load --url http://127.0.0.1:8899 --viewers 5 --seconds 60 [--full]`, `percentile(sorted []time.Duration, p float64) time.Duration`.

- [ ] **Step 1: Write the failing tests**

```go
func TestPercentile(t *testing.T) {
	d := make([]time.Duration, 100)
	for i := range d { d[i] = time.Duration(i+1) * time.Millisecond }
	if got := percentile(d, 0.95); got != 95*time.Millisecond { t.Fatal(got) }
	if got := percentile(nil, 0.95); got != 0 { t.Fatal(got) }
}

func TestLostCountsGapsAcrossSequenceWrap(t *testing.T) {
	c := counter{}
	for _, n := range []uint16{65534, 65535, 0, 2} { c.add(n) }
	if c.lost != 1 { t.Fatal(c.lost) }
}
```

- [ ] **Step 2: Run them, then implement `load`**

Run: `go test ./cmd/probe`, expected FAIL, then PASS after implementing.
One publisher sends 12 Mbps as 60 bursts a second. Each packet carries its sending time, and sender and viewers share one process and clock, so the delay is exact. `--full` adds 6 cameras at 0.5 Mbps and 6 voices at 64 kbps, each watched by the 5 others. Print p50, p95 and p99 delay, lost packets, and the relay's processor use from `/stats` as a share of all cores.

- [ ] **Step 3: Write the 3D page (`scene`)**

A full-screen WebGL scene heavy enough to keep this graphics card at 90% or more, without a frame rate limit. It prints its average fps and the slowest 1% after the given seconds.

- [ ] **Step 4: Measure**

Build first: `go build -o bin/probe.exe ./cmd/probe`. Four runs of 60 seconds, one at a time because they share the processor:

1. `scene` alone.
2. `relay` and `load --viewers 5 --full`.
3. `relay`, `load --viewers 5 --full` and `scene`.
4. `relay`, `encode.cjs` with the choice from Task 3, and `scene`. This is a host who shares and plays.

Runs 1 and 3 give the frame rate loss. Run 4 is reported, with no pass mark, because sharing already costs frames today.

- [ ] **Step 5: Write the numbers into the results file and commit**

Say that a 3D page stood in for a game. Commit message: `Measure the load of hosting a group call`.

### Task 5: Windows Firewall

**Files:** Modify the results file only.

- [ ] **Step 1: See whether a warning appears**

Copy `bin/probe.exe` to a name Windows has not seen, `bin/firewall-test.exe`. Run its `route` command from the Terminal panel with the hotspot on. Note whether Windows Security shows a warning.

- [ ] **Step 2: Cancel it**

The user presses **Cancel**. List the rules with `Get-NetFirewallApplicationFilter | Where-Object Program -like '*firewall-test.exe'`.

- [ ] **Step 3: Measure again**

Run the same `route` command. Expected for a pass: 10 of 10, the same as in Task 1.

- [ ] **Step 4: Write the result and clean up**

Give the user the command that removes the test's own rules, because it needs an administrator. Commit message: `Record how Windows Firewall treats the helper`.

### Task 6: Keep-alive

**Files:** Create `helper/probe/keepalive/worker.js`, `wrangler.jsonc`, `run.mjs`. Modify the spec.

**Interfaces:**
- Produces: a Worker named `tincan-keepalive-test` with one storage-free Durable Object that accepts hibernating WebSockets and sets `setWebSocketAutoResponse` for `ping` and `pong`.
- Produces: `node helper/probe/keepalive/run.mjs <wss address> [minutes]`.

- [ ] **Step 1: Try it locally**

Run `wrangler dev` with the test's config and `run.mjs` for 1 minute.
Expected: 6 sockets open, and each interval that fits gets its `pong`.

- [ ] **Step 2: Deploy, with the user's permission**

Use the separate Wrangler sign-in for Tincan's account, never the default one on this PC. This creates a new Worker. The live `tincan` Worker is not touched.

- [ ] **Step 3: Measure for 30 minutes in the background**

Six sockets with a ping every 60, 120, 300, 600 and 900 seconds, and one with none. At the end, each socket sends one `ping` and must get its `pong` within 10 s. That catches a connection that died silently. Print per interval: still open or not, and after how many minutes it closed.

- [ ] **Step 4: Delete the test Worker, with the user's permission from Step 2**

Check by name that `tincan-keepalive-test` is gone and `tincan` is still there.

- [ ] **Step 5: Put the interval into the spec and commit**

Pings per host per day are 86,400 divided by the interval, and every ping counts as a request. Write how many always-on hosts fit in half of the 100,000 daily requests, leaving the rest for joining and the two-person chat. Commit message: `Measure how often a waiting host has to say it is there`.

### Task 7: Decide

- [ ] **Step 1: Complete the results file**

Start with one table: test, pass mark, measured, pass or fail. Then one paragraph on what changes in the design, and the list "Not tested" from below.

- [ ] **Step 2: Update the spec's numbers and status, run `npm test` and `npm run check`, commit, and take the results to the user**

Expected: 23 tests pass and no type errors, because nothing the app uses has changed. Stage 2 gets its own plan after the user has seen the results.

## Not tested in this stage

- More than one pair of networks. Mobile networks are usually the hardest, but company and school networks can differ.
- Macs and Linux, and graphics cards from AMD or Intel.
- Choosing the size for each viewer from the measured connection. That is built and tested in stage 4.
- A real game. The 3D page is repeatable, a game is not.
