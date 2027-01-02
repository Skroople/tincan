# Hosted Groups, Stage 3: Group Voice. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Up to 6 people in a group talk to each other in a call that the host's PC carries.

**Architecture:** Each person in the call opens one extra WebRTC connection to the host's Tincan window, with 5 fixed voice lines. The host's window puts the other people's voices on those lines and changes them with `replaceTrack`, so nobody reconnects when someone joins or leaves. Who is in the call, and who is on which line, travels over the group's existing message channel.

**Tech Stack:** Electron 45, React 19, TypeScript, WebRTC audio (Opus), Web Audio, vitest.

**Spec:** `docs/superpowers/specs/2027-01-01-hosted-groups-design.md`

## Changes to the design, for the user to approve

1. **The Go helper program waits until stage 4.** The design brings it in with voice. Its real job is passing on video without re-encoding, and voice does not need that. Without it, this stage has no firewall warning, no second program in the installers and no Go build. In stage 4 the helper takes over the work of `voice-rtc.ts` on the host's side. The screens, the messages and the rules stay.
2. **The call goes on when the host leaves only the call.** It ends when they stop hosting or quit. While others talk, the host's PC passes their voices on, and the host sees who is in the call.
3. **After a short network break, people return to the call by themselves** for up to 20 seconds. The design says only that a call ends when the host disappears.
4. **Calls need 0.5.0 on both sides.** Older versions keep chatting in the group and do not see calls.

Measured on 2 January 2027 on this PC, with a hidden host window and 6 constant tones instead of voices:

| | Result |
|---|---|
| Who hears whom | everyone hears exactly the other five |
| Host's window | 25% of one core, about 1.6% of the processor |
| Delay from guest to guest | about 120 ms, against 92 to 105 ms for a direct connection |
| After one person leaves | their line is silent, the other lines go on |

The delay is from 8 tries each way; the first try of each gave no usable value and is left out. Not measured: a real network, Macs, Linux, and slower processors.

## Global Constraints

- The two-person chat and its calls keep working as now. All 112 existing tests stay green.
- At most 6 people in a call. Voice only: no cameras and no screen sharing in groups.
- Voice is sent at 64 kbps per line, as in two-person calls. With 6 people, the host uploads about 2 Mbps.
- A group call is a room. Nobody has to answer, and nobody's microphone opens before they press **Start call** or **Join call**.
- One call at a time in the whole app.
- Mute, deafen, push-to-talk, microphone settings, speaker choice and sound effects work as in two-person calls.
- Data from another PC is checked before use: size, shape, membership.
- Groups stay marked "Beta".
- Only members connected to the host can be in the call. Someone who is removed is cut off at once.
- No new npm dependencies. The server does not change.
- Colour appears only as a thin outline while someone talks.
- Test windows stay hidden or are announced first, because the user may be playing.
- Work on branch `groups-stage-3`. Publishing a release needs the user's word.

## Review Focus

1. Wi-Fi drops for 10 seconds in a call: the person returns by themselves, still muted if they were muted. (Task 2)
2. Someone is removed from the group while they talk: nobody hears them from that moment, and they hear nobody. (Task 2)
3. No microphone, or Windows denies it: the person can still join and listen, and the others see them as muted. (Tasks 2 and 3)
4. The host still has 0.4: guests see why they cannot call, and the chat goes on. (Tasks 2, 4 and 6)
5. Someone in a two-person call joins a group call: the first call ends properly, and only one microphone is open. (Task 4)

## Files

| File | Responsibility |
|---|---|
| `src/renderer/src/lib/group/call-messages.ts` (new) | The messages of a call, their checks, and the choice of lines |
| `src/renderer/src/lib/group/call.ts` (new) | `GroupCall`: one group's call on this PC, as host or guest |
| `src/renderer/src/lib/group/voice-rtc.ts` (new) | The real voice connections |
| `src/renderer/src/lib/voices.ts` (new) | Plays the voices and measures how loud each one is |
| `src/renderer/src/lib/one-call.ts` (new) | One call at a time |
| `src/renderer/src/lib/group/{link,node,session}.ts` | Carry the messages, own the `GroupCall` |
| `src/renderer/src/ui/{App,Group,GroupSettings,Room}.tsx`, `style.css` | Screens |
| `src/main/index.ts`, `src/preload/index.ts` | Staying awake, asking before quitting |
| `test/fake-voice.ts`, `test/group-call.test.ts`, `test/call-messages.test.ts` (new) | Tests |
| `scripts/groups.mjs` | New part `voice`, with six real apps |

---

### Task 1: Messages and lines

**Files:**
- Create: `src/renderer/src/lib/group/call-messages.ts`, `test/call-messages.test.ts`
- Modify: `src/renderer/src/lib/group/link.ts` (add `CallMessage` to `LinkMessage`), `src/renderer/src/lib/group/node.ts`

**Interfaces:**
- Produces:

```ts
export const LINES = 5
export const MAX_SDP_CHARS = 20_000
export interface InCall { id: string; muted: boolean; deafened: boolean }
export type CallMessage =
  /** Guest to host. `n` grows with every try, so a late answer to an earlier one is ignored. */
  | { t: 'call-join'; n: number; sdp: string; muted: boolean; deafened: boolean }
  | { t: 'call-state'; muted: boolean; deafened: boolean }
  | { t: 'call-leave' }
  /** Host to guest. */
  | { t: 'call-joined'; n: number; sdp: string }
  /** To every guest when they connect and after every change. `lines`: whose voice is on each of this guest's lines. */
  | { t: 'call'; people: InCall[]; lines: (string | null)[] }
/** Null for anything that does not have exactly this shape. Unknown members are left out. */
export function readCallMessage(m: unknown, members: string[]): CallMessage | null
/** Keeps everyone on the line they have. Newcomers get the first free one. */
export function assignLines(before: (string | null)[], others: string[]): (string | null)[]
```

- In `node.ts`, beside `files: FileHooks | null`:

```ts
export interface CallHooks { message(from: string, m: unknown): void; links(): void }
call: CallHooks | null = null
```

  `wire` passes every message whose `t` starts with `call` to `call.message`, only for the current link of that member. `call.links()` is called wherever `files.links()` is called in `wire` and `dropped`.

- [ ] **Step 1: Write the failing tests** in `test/call-messages.test.ts`

```ts
test('people keep their line when others come and go', () => {
  const none = [null, null, null, null, null]
  const three = assignLines(none, ['a', 'b', 'c'])
  expect(three).toEqual(['a', 'b', 'c', null, null])
  expect(assignLines(three, ['a', 'c'])).toEqual(['a', null, 'c', null, null])
  expect(assignLines(['a', null, 'c', null, null], ['c', 'd', 'a'])).toEqual(['a', 'd', 'c', null, null])
})
test('messages with a wrong shape are refused', () => {
  const join = { t: 'call-join', n: 1, sdp: 'v=0', muted: false, deafened: false }
  expect(readCallMessage(join, ['a'])).toEqual(join)
  for (const bad of [null, 'call', { ...join, n: '1' }, { ...join, sdp: 'x'.repeat(20_001) }, { ...join, muted: 1 }, { t: 'call-x' },
    { t: 'call', people: 'a', lines: [] }, { t: 'call', people: [], lines: [null] }]) expect(readCallMessage(bad, ['a'])).toBeNull()
})
test('only members count as people in the call', () => {
  const a = { id: 'a', muted: false, deafened: false }
  expect(readCallMessage({ t: 'call', people: [a, { ...a, id: 'x' }], lines: ['a', 'x', null, null, null] }, ['a', 'b']))
    .toEqual({ t: 'call', people: [a], lines: ['a', null, null, null, null] })
})
```

  And in `test/group-node.test.ts`: `a call message reaches the other PC, and a PC without calls ignores it`. Ada and Can are connected; Can has no `call` hooks; Ada sends `{ t: 'call', people: [], lines: [null, null, null, null, null] }`; then Can says "hi" and Ada receives it. With hooks set, Can's `message` gets Ada's ID and the message.

- [ ] **Step 2: Run** `npx vitest run test/call-messages.test.ts test/group-node.test.ts`. Expected: FAIL, `call-messages` cannot be found.
- [ ] **Step 3: Implement** the two functions and the hooks.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `Add the messages of a group call`.

### Task 2: The rules of a call

**Files:**
- Create: `src/renderer/src/lib/group/call.ts`, `test/fake-voice.ts`, `test/group-call.test.ts`

**Interfaces:**
- Consumes: Task 1; `GroupNode.links`, `GroupNode.state`; `VoiceState`, `voice()`, `isMuted()` from `lib/voice-state.ts`.
- Produces:

```ts
/** One person's voice connection. On the host's side line 0 brings the guest's voice. On the guest's side every line brings one. */
export interface VoiceLink {
  incoming: MediaStreamTrack[]
  send(line: number, track: MediaStreamTrack | null): void
  lost(then: () => void): void
  close(): void
}
export interface VoiceRtc {
  /** Guest. `mine` goes out on line 0. */
  offer(mine: MediaStreamTrack | null): Promise<{ sdp: string; accept(answer: string): Promise<VoiceLink>; cancel(): void }>
  /** Host. */
  answer(offer: string): Promise<{ sdp: string; link: VoiceLink }>
}
export type CallPhase = 'idle' | 'joining' | 'in' | 'reconnecting'
export interface GroupCallState {
  phase: CallPhase
  people: InCall[]
  /** False until the host says that it can carry calls. */
  possible: boolean
  voice: VoiceState
  joinedAt: number | null
}
export interface GroupCallTools {
  rtc: VoiceRtc
  /** Opens the microphone. Null when there is none. */
  mic(): Promise<{ track: MediaStreamTrack; stop(): void } | null>
  /** Plays this person's voice, or stops with null. On the host's PC also while they are not in the call, silently. */
  hear(id: string, track: MediaStreamTrack | null, aloud: boolean): void
  now?: () => number
  /** How long to try to come back, in ms. 20,000 by default. */
  comeBack?: number
}
export interface GroupCallEvents {
  state(s: GroupCallState): void
  /** Someone else started a call while this PC was connected. */
  started(by: string): void
  joined(id: string): void
  left(id: string): void
  ended(why: 'left' | 'host-gone' | 'failed'): void
}
export class GroupCall {
  state: GroupCallState
  constructor(node: GroupNode, tools: GroupCallTools, events: GroupCallEvents)
  join(): Promise<void>
  leave(): void
  act(action: VoiceAction): void
  /** The group session calls this after every change of the node's state. */
  nodeChanged(): void
  close(): void
  /** On the host's PC: how many others are in the call. */
  get carrying(): number
}
```

- `test/fake-voice.ts` has `FakeVoice implements VoiceRtc` for each PC, with plain objects as tracks, `cut(pc)`, and `hears(call): string[]`, which follows the lines back to the people whose microphones are on them.

**Rules the tests do not show:**
- The host keeps `people` in the order of joining and sends `call` to every link after each change and in `links()`.
- A guest counts as in the call when `call-joined` was accepted and the host lists them. No answer for 10 seconds is `failed`.
- A guest whose connection breaks goes to `reconnecting`. It joins again when the node is `joined` to the **same** host. It ends with `host-gone` when the node finds another host or nobody, and with `failed` after `comeBack`.
- When only the voice connection breaks, the guest joins again over the group connection, which still works.
- The host takes people out of the call when their link or their voice connection is lost, and when they send `call-leave`.

- [ ] **Step 1: Write the failing tests** in `test/group-call.test.ts`, on top of `group()` from `test/group-people.ts`

| Test | Assertions |
|---|---|
| `six people hear exactly the other five` | For each person, sorted `hears()` equals the other five; the host's `carrying` is 5 |
| `the microphone opens only for people in the call` | After Ada starts a call, Can's `mic` was called 0 times; after `join()` once; after `leave()` its `stop` once |
| `the others are told once that a call started` | Can and Deniz get `started(ada)` once; when Can joins, nobody gets `started`; someone who connects during the call gets none, and sees `people` |
| `someone who leaves frees a line for the next` | Deniz leaves, Elif joins; Can hears Ada and Elif, and the line of Ada did not change |
| `the host leaves the call and the others go on` | Ada's `leave()`; Can and Deniz hear each other, Ada's `phase` is `idle`, `carrying` is 2, and `hear` on Ada's PC had `aloud` false |
| `mute and deafen reach everyone` | Can mutes; `people` on Deniz's PC shows `muted: true` for Can; the same for deafen |
| `after a short break the person is back, still muted` | Can mutes, `cut()`, `reconnect()` within `comeBack`; `phase` goes `reconnecting`, then `in`; Can is listed once and `muted` |
| `when the host is gone the call ends for everyone` | Ada closes; Can and Deniz get `ended('host-gone')` once and both microphones are stopped |
| `with another host, people join a new call` | Can hosts; Deniz's `phase` is `idle`; after both join they hear each other |
| `a removed person is cut off at once` | Ada removes Can during the call; Deniz's `people` is without Can, Can's `hears()` is empty and the microphone is stopped |
| `without a microphone you listen, and show as muted` | `mic` gives null; `phase` is `in`, `hears()` has the others, and `people` shows `muted: true` |
| `a host without calls` | No `call` message arrives; `possible` stays false, and `join()` sends nothing |
| `only a broken voice connection is mended alone` | `cut` the voice connection only; the node stays `joined`, and the person hears the others again |

- [ ] **Step 2: Run** `npx vitest run test/group-call.test.ts`. Expected: FAIL, `call` cannot be found.
- [ ] **Step 3: Implement** `GroupCall`.
- [ ] **Step 4: Run** the same command, then `npx vitest run`. Expected: PASS, all files.
- [ ] **Step 5: Commit** `Add the rules of a group call`.

### Task 3: Real voices

**Files:**
- Create: `src/renderer/src/lib/group/voice-rtc.ts`, `src/renderer/src/lib/voices.ts`
- Modify: `src/renderer/src/lib/group/link.ts` (export `SERVERS`, `GATHER_MS`, and the goodbye on quit for these connections too), `src/renderer/src/lib/group/session.ts`, `src/renderer/src/ui/Group.tsx`, `scripts/groups.mjs`

**Interfaces:**
- Consumes: `VoiceRtc`, `GroupCall` from Task 2; `Mic` from `lib/mic.ts`.
- Produces:

```ts
// voice-rtc.ts
export const voiceRtc: VoiceRtc
// voices.ts
export class Voices {
  set(id: string, track: MediaStreamTrack | null, aloud: boolean): void
  /** In dB, -100 when silent. */
  level(id: string): number
  route(o: { volume: number; speakerId: string; deafened: boolean }): void
  close(): void
}
// session.ts, on GroupSession
readonly call: GroupCall
level(id: string): number
// GroupState
call: GroupCallState
```

**Decisions:**
- The guest offers line 0 as `sendrecv` and lines 1 to 4 as `recvonly`. The host answers `sendrecv` and `sendonly`. Lines never change during a call, only their tracks do.
- Each sending line gets `maxBitrate: 64_000`, `priority: 'high'`, `networkPriority: 'high'`.
- Every received voice has its own `Audio` element, which is muted when `aloud` is false or the person is deafened. Chromium passes a received voice on only while some element plays it.
- `connectionState` `failed` is lost at once, `disconnected` after 5 seconds, as in `link.ts`.
- A microphone that cannot be opened shows the same notice as in two-person calls.
- In this task the screen gets only the plain buttons **Start call**, **Join call** and **Leave**.

- [ ] **Step 1: Write the failing check**: part `voice` in `scripts/groups.mjs`, first with 3 apps. Each app gets its own tone as microphone (`--use-fake-device-for-media-stream`, `--use-fake-ui-for-media-stream`, `--use-file-for-fake-audio-capture=<wav>`): 600, 800 and 1000 Hz, 250 ms on and 250 ms off, with noise suppression switched off in the settings, because it removes steady tones. The script wraps `RTCPeerConnection` before the page loads and measures the frequencies in the received tracks. Each app must hear the other two tones and not its own within 2 seconds of joining.
- [ ] **Step 2: Run** `npm run build && node scripts/groups.mjs voice`. Expected: FAIL, there is no button "Start call".
- [ ] **Step 3: Implement** `voice-rtc.ts`, `voices.ts`, the wiring in `GroupSession` and the three buttons.
- [ ] **Step 4: Run** the same command and `npm run check`. Expected: every line `ok`, no type errors.
- [ ] **Step 5: Commit** `Let people in a group hear each other`.

### Task 4: Screens, keys and sounds

**Files:**
- Create: `src/renderer/src/lib/one-call.ts`, `test/one-call.test.ts`
- Modify: `src/renderer/src/ui/{App,Group,Room}.tsx`, `src/renderer/src/style.css`, `src/renderer/src/lib/session.ts`, `src/renderer/src/lib/group/session.ts`

**Interfaces:**
- Consumes: `GroupSession.call`, `GroupSession.level(id)`.
- Produces:

```ts
// one-call.ts
/** Ends the call that is going on, if any, and tells the main process. Returns what to run when the new call is over. */
export function takeCall(leave: () => void, tell?: (active: boolean) => void): () => void
// Room.tsx: new optional props of Person. The tile sets its own `--level`.
hue?: number; level?: () => number
```

`takeCall` replaces the direct use of `window.tincan.inCall` in `session.ts`. The two-person call takes it when it is started or answered, not while it rings.

**What the screen shows:**

| Situation | Controls below the tiles |
|---|---|
| No call, at least 2 members, connected | **Start call** |
| Others are in a call | "Ada and Can are in a call" and **Join call**. With three or more: "Ada, Can and 2 more are in a call" |
| In the call | Microphone, headphones, **Leave**, time, settings. The same buttons as in a two-person call |
| Joining, reconnecting | The same with "Connecting" or "Reconnecting" instead of the time |
| The host has an older version | "Calls work after the host updates Tincan." |

- In the call, `data-layout` is `call`, so the tiles get the wide side. Tiles of people in the call get an outline in their own colour while they talk, and the icons for muted and deafened. Other members stay as tiles with "Not in the call" or "Offline".
- While another chat is open, the bar at the top says "In a call in Friday crew" with **Show**.
- The global keys go to the call that is going on, whichever chat is open.
- When someone starts a call: the `ring` sound once, and the notification "Ada started a call in Friday crew". Within the call: `join` and `leave` when others come and go, `lost` when reconnecting, and the known mute and deafen sounds.
- Notices at the end: "{name} stopped hosting, so the call ended." and "The call was lost. Join again when your connection is back."

- [ ] **Step 1: Write the failing tests** in `test/one-call.test.ts`

```ts
test('a new call ends the one before', () => {
  const log: string[] = []
  const tell = (on: boolean) => { log.push(on ? 'on' : 'off') }
  const firstOver = takeCall(() => { log.push('leave first'); firstOver() }, tell)
  const secondOver = takeCall(() => log.push('leave second'), tell)
  expect(log).toEqual(['on', 'leave first', 'on'])
  firstOver() // Ending the old call late does not mark the new one as over.
  expect(log).toEqual(['on', 'leave first', 'on'])
  secondOver()
  expect(log.at(-1)).toBe('off')
})
```

- [ ] **Step 2: Run** `npx vitest run test/one-call.test.ts`. Expected: FAIL, `one-call` cannot be found.
- [ ] **Step 3: Implement** `takeCall` and use it in both kinds of call. Run the test again. Expected: PASS.
- [ ] **Step 4: Extend** the script part `voice` with: the outline of the right tile while a tone plays; mute by button and by global key; the call bar beside another chat; a person in a two-person call who joins the group call (the other side sees the first call end, and only one microphone track is live). Run it. Expected: FAIL at the outline.
- [ ] **Step 5: Implement** the screens, keys, sounds and notices.
- [ ] **Step 6: Run** `npm run build && node scripts/groups.mjs voice`. Expected: every line `ok`.
- [ ] **Step 7: Look** at screenshots at 980x692, 1440x900 and 420x480 with 1, 2, 3 and 6 people, in and outside the call, with a 32-character name. Nothing is cut off or covers something else. Every button can be reached with the keyboard.
- [ ] **Step 8: Commit** `Add the screens for group calls`.

### Task 5: The host's PC during a call

**Files:**
- Modify: `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src/lib/group/session.ts`, `src/renderer/src/ui/GroupSettings.tsx`, `scripts/groups.mjs`

**Interfaces:**
- Consumes: `GroupCall.carrying`.
- Produces: `window.tincan.carrying(count: number): Promise<void>`. The renderer calls it with the sum over all groups whenever it changes.

**Decisions:**
- While this PC is in a call or carries one, `powerSaveBlocker.start('prevent-app-suspension')` is active. The screen may still turn off.
- Quitting while `carrying > 0` asks first, in the `before-quit` handler: "Quit and end the call for 3 people?" with **Stay** (default) and **Quit**. When Windows shuts down, nothing is asked.
- **Stop hosting** in the group settings asks the same way inside the dialog when `carrying > 0`: "This ends the call for 3 people."
- "Restart to update" is refused while `carrying > 0`, with the message that already exists for calls.

- [ ] **Step 1: Extend** the script part `voice`: quitting the host's app with 2 guests in the call leaves it running (the dialog is answered by replacing `dialog.showMessageBox` through the inspector, once with **Stay** and once with **Quit**); `powerSaveBlocker.isStarted` is true during the call and false after it. Run it. Expected: FAIL, the app quits without asking.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run** it again. Expected: every line `ok`. After **Quit**, the guests see "{name} stopped hosting, so the call ended." within 2 seconds.
- [ ] **Step 4: Commit** `Ask before quitting ends a call for others`.

### Task 6: Six real apps, and everything from before

**Files:**
- Modify: `scripts/groups.mjs`, `README.md`, `package.json`, `package-lock.json`, `docs/superpowers/specs/2027-01-01-hosted-groups-design.md`
- Create: `docs/superpowers/results/2027-01-02-hosted-groups-stage-3.md`

- [ ] **Step 1: Run the part `voice` with 6 apps** with hidden windows. Pass marks:

| Check | Pass mark |
|---|---|
| Everyone hears exactly the other five | within 2 s of joining |
| Mute silences that person for all | within 0.5 s |
| The host leaves the call | the others are never silent for more than 0.5 s |
| A guest loses the connection for 8 s | back in the call by themselves |
| A 300 MB file is sent during the call | less than 1% of the voice is made up by the receiver (`concealedSamples`) |
| The host's app with 6 people talking | at most 5% of the whole processor |
| The host quits, another person hosts | a new call works |
| 10 minutes with 6 people | nobody drops out, and the host's memory grows by less than 50 MB |

- [ ] **Step 2: Run everything from before**: `npx vitest run`, `npm run check`, `node scripts/groups.mjs chat file host`, and the two-person call, sharing and chat tests. Expected: all pass.
- [ ] **Step 3: Test against the released 0.4.1**: a 0.4.1 guest in a group with a 0.5.0 host, and the other way round. Expected: chat works in both, and the 0.5.0 guest sees "Calls work after the host updates Tincan."
- [ ] **Step 4: Write** the results file with the measured numbers and what was not tested. Update the README (groups have voice calls, the host's upload, what ends a call), add "Changes approved with stage 3" to the spec, and set the version to 0.5.0.
- [ ] **Step 5: Run** `npm run dist` and `node scripts/smoke.mjs dist/win-unpacked/Tincan.exe`. Expected: the first screen appears.
- [ ] **Step 6: Commit** `Test group calls with six apps and prepare 0.5.0`.

### Task 7: Review and release

- [ ] **Step 1: Review** the whole branch against the spec and the Review Focus, as superpowers:executing-plans describes. Fix what is important, each with a test that failed first.
- [ ] **Step 2: Ask the user** for their word to merge, push and release 0.5.0.
- [ ] **Step 3: Release**, then check that the published files match their checksums and that the installed app updates with **Restart to update** and opens again. This is the first update since the shortcut problem of 2 January 2027.
- [ ] **Step 4: With a friend in another home**: a group call of 10 minutes, with push-to-talk in a game, and then with the friend as the host. Only the user can do this.

## Not in this stage

Cameras and screen sharing in groups (stage 4), a volume for each person, moving a call to another host, and recording.
