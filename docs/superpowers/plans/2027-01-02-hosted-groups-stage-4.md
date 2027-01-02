# Hosted groups, stage 4: cameras and screen sharing

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everyone in a group call can turn on a camera, and one person at a time can share a screen with sound, with the host's PC passing the video on without re-encoding it.

**Architecture:** A small Go program (`helper/`, Pion) runs beside Tincan on the host's PC. Everyone in the call, the host's own window included, opens one extra connection to it with a fixed set of lines. Voices keep the path they have since stage 3, so a video problem never breaks talking. The host's window stays in charge: it passes offers and answers over the signed group connections, and tells the helper whose picture belongs on which line.

**Tech stack:** Go 1.27 and Pion WebRTC v4, Electron 45, React 19, TypeScript, vitest, electron-builder.

**Spec:** `docs/superpowers/specs/2027-01-01-hosted-groups-design.md`

## Decisions made for this stage

The user approved decisions in advance on 2 January 2027. Where these differ from the spec, they replace it, and Task 7 adds them to the spec.

1. **Only video uses the helper.** Voice stays in the host's window, where it is tested and works with 0.5.0.
2. **The video connection opens when somebody first turns on a camera or a screen.** A call with voices only starts no helper and causes no firewall question.
3. **All qualities in groups, 720p to 2160p at 30 or 60 fps** (480p was removed during the build, at the user's wish). The user asked for them after the spec was written. The picker says what the chosen one costs the host's upload.
4. **H.264 only.** The helper cannot convert video, so everyone must be able to decode what one person sends, and H.264 is the codec that every system has.
5. **Two sizes.** Camera: 720p30 at 1.5 Mbps and 360p30 at 0.35 Mbps. Screen: the chosen quality, and 720p30 at 3 Mbps (360p30 at 1 Mbps when 720p or less was chosen).
6. **The size follows each viewer's own connection,** judged by lost packets and by a growing delay. Viewers start with the small size and get the large one when the line stays clean.
7. **The host's upload limit** is in Group settings: no limit, 10, 20, 50 or 100 Mbps.

## Global constraints

- Groups have at most 6 people, all of whom can have a camera on. One shared screen at a time.
- Versions 0.4.x and 0.5.0 keep working in the same group. They do not see video.
- The helper gets no secrets, opens no files, and reads only what Tincan gives it. It ends when Tincan ends.
- No administrator rights, no firewall changes, no costs, no server change.
- The helper program must be able to ship for Windows x64, Linux x64, macOS x64 and arm64, without cgo.
- Texts in the app are plain and short. Tests run hidden and silent.

## Review focus

1. Two people press Share at the same moment: one shares, the other one's sharing stops with a message.
2. The helper crashes or is blocked: voices go on, and video comes back or says that it cannot connect.
3. The person whose camera or screen is on loses the network, or quits: their picture goes away for everyone and does not stay frozen.
4. A camera is turned off and on many times, or the screen moves from one person to another: viewers always see the right person.
5. Someone with a slow connection: their voice stays clear and nobody else's picture gets worse.

---

### Task 1: The helper passes on a whole room

**Files:** create `helper/room/room.go`, `helper/room/source.go`, `helper/room/room_test.go`; delete `helper/relay/` and `helper/cmd/probe/load*.go` (the load is measured with real apps in Task 6).

**Interfaces, produces:**

```go
package room
const Cameras = 5 // camera lines; then the screen, its sound, then what this person sends: camera, screen, screen sound
func New(limited func(bool)) (*Room, error)
func (r *Room) Join(id string, offer webrtc.SessionDescription, local bool) (webrtc.SessionDescription, error)
func (r *Room) Lines(id string, lines []string) // whose camera is on lines 0 to 4, "" for nobody
func (r *Room) Screen(id string)                // who shares, "" for nobody
func (r *Room) Leave(id string)
func (r *Room) Limit(bitsPerSecond int)         // 0 means no limit
func (r *Room) Close()
```

Line order in every offer: 0–4 cameras in, 5 screen in, 6 screen sound in, 7 own camera, 8 own screen, 9 own screen sound. The two own video lines carry the sizes `l` and `s` as simulcast.

- [ ] Tests, each with real Pion connections on this PC: `TestCameraReachesTheRightLine`, `TestScreenAndSoundReachEveryoneElse`, `TestLineChangesToAnotherPerson` (numbers go on without a jump, and the first packet of the new picture starts a key frame), `TestLeavingEndsOnlyTheirOwn`, `TestJoiningAgainReplacesTheOldConnection`, `TestOfferWithOtherLinesIsRefused`, `TestKeyFrameRequestsReachTheSender`.
- [ ] Run `go test ./room`: fails, the package does not exist.
- [ ] Implement. A viewer's line changes its source or size only on a packet that starts an H.264 key frame (`startsKeyFrame(payload []byte) bool`: NAL type 5 or 7, alone, first in a STAP-A, or at the start of an FU-A). Addresses: answer 200 ms after the first public address, at the latest after 2 s, and without any public address when `local`.
- [ ] `go vet ./... && go test ./...`: pass. Commit.

### Task 2: Each viewer gets the size their connection carries

**Files:** create `helper/room/budget.go`, `helper/room/budget_test.go`; modify `room.go`.

**Interfaces, produces:**

```go
type link struct { … }                                           // one viewer's connection as the budget sees it
func (l *link) report(now time.Time, lost float64, rtt time.Duration) // from each receiver report
func (l *link) allowed(now time.Time, sending int) int           // bits per second
func share(wishes []wish, links map[string]int, limit int) ([]grant, bool) // true when the limit took something away
```

Rules: a connection is *behind* when more than 5% is lost, or the delay is over 200 ms above its lowest of the last 60 s. When behind: 70% of what it got, and no more tries for 5 s, then 10, 20, 40, at most 60 s after every failed try. When clean for that long: one size up. Order of giving: screen sound, small screen, small cameras, large screen, large cameras. What does not fit at all is left out, cameras first.

- [ ] Tests: `TestSlowViewerGetsTheSmallSize`, `TestOneSlowViewerChangesNobodyElse`, `TestTriesAgainLaterAndWaitsLongerEachTime`, `TestLimitIsSharedFairly`, `TestLimitSaysWhenItTakesSomethingAway`, `TestCamerasGoBeforeTheScreen`.
- [ ] Fail, implement, pass, commit.

### Task 3: The helper as a program, and Tincan starts it

**Files:** create `helper/cmd/video/main.go`, `helper/cmd/video/main_test.go`, `scripts/helper.mjs`, `src/main/video.ts`, `test/video-helper.test.ts`; modify `electron-builder.yml`, `package.json`, `.github/workflows/build.yml`, `.gitignore`, `src/main/index.ts`, `src/preload/index.ts`, `scripts/smoke.mjs`.

**Interfaces, produces:** one JSON object per line on stdin and stdout.

```
in   {"n":1,"do":"join","room":"…","id":"…","sdp":"…","local":true}   out {"n":1,"sdp":"…"} or {"n":1,"error":"…"}
in   {"do":"lines","room":"…","id":"…","lines":["…",null,…]}  {"do":"screen","room":"…","id":"…"}
in   {"do":"leave","room":"…","id":"…"}  {"do":"close","room":"…"}  {"do":"limit","mbps":0}
out  {"room":"…","limited":true}
```

```ts
// window.tincan.video, and VideoHelper in src/main/video.ts
join(room: string, id: string, sdp: string, local: boolean): Promise<string>
lines(room: string, id: string, lines: (string | null)[]): Promise<void>
screen(room: string, id: string | null): Promise<void>
leave(room: string, id: string): Promise<void>
close(room: string): Promise<void>
limit(mbps: number): Promise<void>
onLimited(run: (e: { room: string; limited: boolean }) => void): () => void
```

- [ ] Go test `TestProgramEndsWhenInputCloses`, `TestBadLineIsAnsweredWithAnError`. Vitest: `VideoHelper` starts the program at the first `join`, sends the limit and the lines again after a crash, rejects open requests when it dies, and ends it when the last room closes.
- [ ] `npm run helper` builds `helper/bin/<os>-<arch>/tincan-video[.exe]` for this PC, and with `--all` for every processor of this system. `npm run dist` runs it with `--all` first. electron-builder puts it into `resources/`. On Windows it carries Tincan's name and icon.
- [ ] `smoke.mjs` also checks that the packaged helper answers. Pass, commit.

### Task 4: The rules of video in a call

**Files:** create `src/renderer/src/lib/group/video.ts`, `src/renderer/src/lib/group/video-rtc.ts`, `test/group-video.test.ts`, `test/fake-video.ts`; modify `call-messages.ts`, `call.ts`, `test/call-messages.test.ts`.

**Interfaces, produces:**

```ts
interface InCall { id: string; muted: boolean; deafened: boolean; camera: boolean; screen: boolean }
type CallMessage = …
  | { t: 'call-state'; muted; deafened; camera; screen }
  | { t: 'video-join'; n: number; sdp: string }   // guest to host
  | { t: 'video-joined'; n: number; sdp: string } // host to guest
  | { t: 'video-no'; n: number }                  // the host has no helper that works
  | { t: 'call'; people; lines; video: boolean }  // video: this host passes video on
interface VideoLink { cameras: MediaStreamTrack[]; screen: MediaStreamTrack; sound: MediaStreamTrack; send(what: Sending): void; lost(then: () => void): void; close(): void }
interface Sending { camera: MediaStreamTrack | null; cameraLarge: boolean; screen: MediaStreamTrack | null; sound: MediaStreamTrack | null; choice: ScreenChoice }
// GroupCall
setCamera(track: MediaStreamTrack | null): void
setScreen(stream: MediaStream | null, choice?: ScreenChoice): void
// GroupCallState gains: video: 'none' | 'ready' | 'connecting' | 'on' | 'failed'
```

Messages without the new fields mean camera and screen off, and no video. A description may have up to 60,000 characters in the two video messages.

- [ ] Tests: older messages still read; the connection opens only when a picture is on; the right track for each person; only one screen, and the later one is told to stop; the camera's large size goes off with more than two cameras or a shared screen; a lost video connection comes back while voices go on; after three failures `failed`, and again tried when somebody turns on a picture; leaving, losing the host and being removed end everything; a host that is not in the call passes video on; an older host gives `none`.
- [ ] Fail, implement, pass, commit.

### Task 5: Cameras, screens and the limit on the screen

**Files:** create `src/renderer/src/lib/capture.ts`, `src/renderer/src/lib/shared-sound.ts` (both taken out of `session.ts`, used by both kinds of call); modify `session.ts`, `group/session.ts`, `ui/Group.tsx`, `ui/Room.tsx`, `ui/Controls.tsx`, `ui/Conversation.tsx`, `ui/ScreenPicker.tsx`, `ui/GroupSettings.tsx`, `ui/App.tsx`, `style.css`, `shared/app.ts`.

- [ ] `capture.ts`: `openCamera(settings): Promise<MediaStream>`, `openScreen(sourceId, choice): Promise<MediaStream>`. `shared-sound.ts`: `class SharedSound { play(stream: MediaStream | null): void; route({ shared, volume, speakerId, deafened }): void }`.
- [ ] `GroupSession`: `toggleCamera()`, `shareScreen(id, choice)`, `stopScreen()`, sounds as in two-person calls, notices: "{name} is already sharing a screen.", "Video could not connect. You can still talk."
- [ ] `Group.tsx`: the shared screen takes the large area with the sharer's name and the received size, and the tiles become one row below it. Camera and share buttons appear when the host passes video on. While someone else shares, Share is off and its title says who shares. With an older host: "Cameras work after the host updates Tincan."
- [ ] `ScreenPicker`: in a group, `This uses about {n} Mbps of {host}'s upload.` with n = bitrate × viewers.
- [ ] `GroupSettings`: "Most upload for video" with No limit, 10, 20, 50, 100 Mbps, and "Your limit is lowering the picture quality." while that is so.
- [ ] `npm run check`, `npx vitest run`. Look at screenshots: 2, 3 and 6 people, with and without cameras and a screen, wide and narrow. Commit.

### Task 6: Six real apps

**Files:** modify `scripts/groups.mjs` (part `video`), create `docs/superpowers/results/2027-01-02-hosted-groups-stage-4.md`.

- [ ] Six apps with made-up cameras and one shared screen. Pass marks: every picture shows the right person; first picture within 3 s; helper under 5% of all cores and no lost voice; only one can share; the sharer quits, the host's helper is killed, a guest loses the network, the host leaves the call; a viewer limited to 2 Mbps gets the small size while the others keep the large one; 0.5.0 as a guest and as a host still talks.
- [ ] Each quality from 720p30 to 2160p60 between two apps in a group: size and frame rate as received.
- [ ] Run every older part again. Write the results. Commit.

### Task 7: Documents

- [ ] Add the decisions above to the spec, update the README. The groups stay a beta until the call between real homes. Commit. The release follows together with the chat basics.
