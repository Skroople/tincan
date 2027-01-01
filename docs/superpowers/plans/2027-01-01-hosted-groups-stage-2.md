# Hosted Groups, Stage 2: Group Chat. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Up to 6 people chat and send files in a group that one of their PCs hosts, without accounts or costs.

**Architecture:** A new, storage-free class on the Cloudflare server introduces PCs to each other. Guests then connect straight to the host's Tincan window with two WebRTC data channels, one for messages and one for files. Every PC keeps all messages in an encrypted SQLite file. Every message is signed by its author, and the member list is signed by the creator.

**Tech Stack:** Electron 45 (`node:sqlite`, `safeStorage`), React 19, TypeScript, WebCrypto (Ed25519, X25519, AES-GCM), WebRTC data channels, Cloudflare Workers and Durable Objects, vitest.

**Spec:** `docs/superpowers/specs/2027-01-01-hosted-groups-design.md`

## Changes to the design, for the user to approve

1. **The helper program waits until stage 3.** The design has it carry messages and files too. Tincan's window can do that alone, so stage 2 adds no program, no firewall warning and no Go build. Stage 3 adds the helper for voice and video. All group code talks to a small `Link` interface, so chat can move to the helper later if that turns out better.
2. **The upload limit setting waits for stage 4.** Without calls there is nothing to limit.
3. **Only the creator sees the invite code and can remove people.** A removal changes the code, and only the creator's PC can add people.
4. **On disk, texts, names, files and keys are encrypted. Message times, sizes and the members' random IDs are not**, because the app sorts and compares by them.
5. **Someone who leaves stays in the list as offline until the creator removes them**, because only the creator can sign a new list.
6. **Tincan contains the address of your Cloudflare server**, as the default meeting point for everyone who downloads it.

Checked on 1 January 2027 in this Electron version: SQLite, both key types, and a data channel moving 200 MB in 9.2 s between two connections in one window.

## Global Constraints

- The two-person chat keeps working exactly as now: its server class, stored data, invite codes and `account.bin` are not changed, and its 23 tests stay green.
- At most 6 members. Files up to 2 GB. Pictures up to 10 MB are copied to everyone. Group files use at most 10 GB on each PC by default.
- Group codes start with `tincan2.`.
- The meeting point stores nothing, cannot read what passes through, and has one switch that turns groups off.
- A waiting PC pings the meeting point every 300 seconds. A connected guest leaves it.
- First-time joining works only while the creator hosts. Nothing starts hosting on a guest's PC by itself. Hosting never moves by itself.
- Data from another PC is checked before use: size, shape, membership, signature.
- Received files are never opened automatically.
- The app says that members can see each other's IP address when someone starts or joins a group.
- Groups are marked "Beta".
- No new npm dependencies.
- Work on branch `groups-stage-2`. Deploying the server and publishing a release each need the user's word.

## Review Focus

1. Two PCs start hosting at the same moment: everyone ends up with the same host, and no message is lost. (Task 5)
2. Someone who was removed comes back with the old code: they are refused and told so, and their earlier messages stay readable for the others. (Task 5)
3. The system's secure storage no longer opens the saved key, for example after moving to another PC: Tincan still starts, and the old file is kept beside the new one, never deleted. (Task 3)
4. The sender quits halfway through a file: the receiver sees who has to be online, no broken file opens, and trying again works. (Task 6)
5. A PC wakes from sleep, or its clock is hours off: it reconnects within 30 seconds, and its messages still land at the right place. (Task 5)

## Files

| File | Responsibility |
|---|---|
| `server/src/meeting.ts` (new) | `Meeting`: passes sealed messages between PCs at one address |
| `server/src/index.ts`, `server/wrangler.jsonc` | Route `/g/`, limits, off switch |
| `shared/group.ts` (new) | Types, limits and meeting point messages |
| `src/main/group-store.ts` (new) | SQLite and encrypted files. No Electron imports, so tests use the real thing |
| `src/main/groups.ts` (new) | Opens the store with the system's key, answers the window |
| `src/renderer/src/lib/group/identity.ts` (new) | Keys, codes, signatures, checks |
| `src/renderer/src/lib/group/handshake.ts` (new) | Proving who is who through the meeting point |
| `src/renderer/src/lib/group/meeting.ts` (new) | Connection to the meeting point |
| `src/renderer/src/lib/group/link.ts` (new) | `Link`, over WebRTC data channels |
| `src/renderer/src/lib/group/node.ts` (new) | One group: hosting, joining, members, exchanging messages |
| `src/renderer/src/lib/group/files.ts` (new) | Moving files between PCs |
| `src/renderer/src/lib/group/session.ts` (new) | `GroupSession`: what the screens read and call |
| `src/renderer/src/ui/ChatMenu.tsx`, `Group.tsx`, `GroupSettings.tsx` (new) | The screens |
| `lib/chat.ts`, `lib/session.ts`, `ui/Messages.tsx`, `ui/Composer.tsx`, `ui/Start.tsx`, `ui/App.tsx`, `style.css` | Work with both kinds of chat |

---

### Task 1: Meeting point

**Files:** Create `server/src/meeting.ts`, `shared/group.ts`, `server/test/meeting.test.ts`, `server/test/dev-server.ts`. Modify `server/src/index.ts`, `server/wrangler.jsonc`, `server/test/server.test.ts` (only to use `dev-server.ts`).

**Interfaces:**
- Produces: `GET /g/<22 characters>/ws?as=host|guest` as a WebSocket.
- Produces, in `shared/group.ts`:

```ts
export type ToMeeting = { t: 'to'; to: number; body: string }
export type FromMeeting =
  | { t: 'you'; id: number; hosts: number[]; now: number }
  | { t: 'hosts'; hosts: number[] }
  | { t: 'from'; from: number; body: string }
export const MEETING_CLOSED = { full: 4000, off: 4003, busy: 4029 } as const
export const MAX_MEETING_CHARS = 32 * 1024
export const MEETING_PING_MS = 300_000
```

- Produces: `startServer(port: number, vars: Record<string, string>): Promise<{ stop(): void }>` in `dev-server.ts`, taken from the existing `beforeAll`.

- [ ] **Step 1: Write the failing tests** in `meeting.test.ts`, on port 8797, and a second server on port 8796 with `GROUPS: 'off'`:

```ts
test('a guest learns who hosts and the time, and talks only to the host', async () => {
  const host = await meet(group, 'host'), other = await meet(group, 'guest'), guest = await meet(group, 'guest')
  const me = await guest.next('you')
  const { id } = await host.next('you')
  expect(me.hosts).toEqual([id])
  expect(Math.abs(me.now - Date.now())).toBeLessThan(5000)
  guest.send({ t: 'to', to: id, body: 'sealed' })
  expect(await host.next('from')).toEqual({ t: 'from', from: me.id, body: 'sealed' })
  await expect(other.next('from')).rejects.toThrow()
})
test('guests hear when a host arrives and leaves')        // `hosts` is [id], then []
test('guests cannot message each other')                  // the other guest receives nothing
test('another group hears nothing')
test('the 17th connection to a group is closed with 4000')
test('a message over 32 KB closes that connection only')
test('garbage and unknown targets are ignored')           // the connection still answers ping
test('closed with 4003 while groups are off, and the two-person chat still works')
test('closed with 4029 after 60 connections in a minute from one address')   // last in the file, it uses up the limit
```

- [ ] **Step 2: Run them.** `npx vitest run server/test/meeting.test.ts`. Expected: FAIL, connections are refused with 404.
- [ ] **Step 3: Implement.** `Meeting` uses hibernating WebSockets with `setWebSocketAutoResponse` for ping and pong, and keeps `{ id, host }` in each socket's attachment. It never touches `ctx.storage`. When someone connects, it closes hosts whose last ping is older than 11 minutes (`getWebSocketAutoResponseTimestamp`, or the connect time in the attachment), so a host that lost power does not stay listed. In `index.ts`, `env.GROUPS === 'off'` and `env.LIMIT?.limit({ key: ip })` are checked before the class is reached, and the refused socket is accepted and closed with its code. `wrangler.jsonc` gets the binding `MEETING`, migration `v2` with `new_sqlite_classes: ["Meeting"]` (the free plan accepts only this kind), `"vars": { "GROUPS": "on" }`, and `ratelimits` with 60 per 60 seconds.
- [ ] **Step 4: Run all server tests.** `npx vitest run server`. Expected: PASS, including every old one.
- [ ] **Step 5: Commit.** `Add a meeting point that helps PCs find a group's host`

Cloudflare's pages do not say whether `ratelimits` works on the free plan. The deployment in Task 10 shows it. If it is refused, the binding is left out, `env.LIMIT?.` skips the check, and the user is told.

---

### Task 2: Keys, codes, signatures

**Files:** Create `src/renderer/src/lib/group/identity.ts`, `test/group-identity.test.ts`. Modify `shared/group.ts`.

**Interfaces:**
- Produces, in `shared/group.ts`:

```ts
export const GROUP_PROTOCOL = 1
export const MAX_MEMBERS = 6
export const MAX_GROUP_FILE_BYTES = 2 * 1024 ** 3
export const AUTO_PICTURE_BYTES = 10 * 1024 ** 2
export const DEFAULT_MEETING = 'https://tincan.skroople.workers.dev'

/** A member's ID is their public signing key, as 43 characters. */
export interface Roster { group: string; v: number; name: string; creator: string; members: string[]; removed: string[]; sig: string }
export interface GroupItem {
  id: string; kind: 'msg' | 'react' | 'profile'; author: string; target: string | null
  /** Set by the author, by the meeting point's clock. An edit keeps it and raises `v`. */
  at: number; v: number; body: string; sig: string
}
export interface GroupFile { id: string; name: string; type: string; size: number; hash: string }
export interface GroupCode { group: string; creator: string; secret: string; server: string }
/** What one PC stores about one group. `key` is the private signing key. `roster` is null until the creator let you in. `clock` is how far the meeting point's clock was ahead of this PC's, in ms. */
export interface GroupRecord { code: GroupCode; me: string; key: string; roster: Roster | null; autoHost: boolean; removed: boolean; clock: number }
```

- Produces, in `identity.ts`: `newMember(): Promise<{ me: string; key: string }>`, `encodeGroupCode(code): Promise<string>`, `decodeCode(text): Promise<{ kind: 'two'; invite: Invite } | { kind: 'group'; code: GroupCode } | null>`, `sign(key: string, context: string, value: unknown): Promise<string>`, `verify(member: string, context: string, value: unknown, sig: string): Promise<boolean>`, `signItem(key, group, item: Omit<GroupItem, 'sig'>): Promise<GroupItem>`, `validItem(group, roster, item: unknown, now: number): Promise<boolean>`, `signRoster(key, roster: Omit<Roster, 'sig'>): Promise<Roster>`, `validRoster(code, roster: unknown): Promise<boolean>`, `newItemId(author): string`, `newer(a: GroupItem, b: GroupItem | undefined): boolean`.

- [ ] **Step 1: Write the failing tests:**

```ts
test('a group code survives a round trip, with spaces and line breaks added')
test('a damaged group code is refused')                         // one changed character gives null
test('a two-person code still opens as one')                    // kind 'two', same invite as decodeInvite
test('0.3.0 refuses a group code')                              // decodeInvite(groupCode) is null
test('a signed item is valid, and no field can be changed')     // change id, kind, target, at, v, body in turn: all false
test('a signature from one group does not count in another')
test('items from strangers are refused, from removed members accepted')
test('an id must belong to its author')                         // Ada signs an item with an id that starts with Can's key: false
test('a reaction must be one member\'s own')                    // id r:<target>:<author>, same for p:<author>
test('too long, or more than an hour in the future, is refused') // body over 64 KB; at = now + 3_600_001
test('only the creator can sign the member list')
test('a list with 7 members, a duplicate, or without the creator is refused')
test('the higher version wins, and a tie is the same everywhere') // newer(a, b) !== newer(b, a) for equal v
```

- [ ] **Step 2: Run them.** `npx vitest run test/group-identity.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Signed bytes are `tincan2:<context>\n` followed by `JSON.stringify` of an array of the fields in a fixed order. A code is group (16 bytes), creator key (32), secret (16), checksum (4), server address, using the helpers in `crypto.ts`. Message IDs are the first 16 characters of the author's key, a dot, and 16 random characters, so nobody can replace another person's message under the same ID. A tie in `newer` goes to the larger signature.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `Add group codes, member keys and signatures`

---

### Task 3: Storage on each PC

**Files:** Create `src/main/group-store.ts`, `src/main/groups.ts`, `test/group-store.test.ts`. Modify `src/main/index.ts` (register the calls), `src/preload/index.ts`.

**Interfaces:**
- Consumes: the types from Task 2.
- Produces, in `shared/group.ts`, implemented by `GroupStore` in the main process and by `window.tincan.groups` in the window:

```ts
export interface GroupStorage {
  list(): Promise<GroupRecord[]>
  save(record: GroupRecord): Promise<void>
  /** Forgets the group with its messages and files. */
  leave(group: string): Promise<void>
  /** Keeps the newest version of each. With `sent` false (your own, not with anyone yet) the given one always replaces. Returns what changed. */
  put(group: string, items: GroupItem[], sent: boolean): Promise<GroupItem[]>
  /** The newest `limit` messages before `before` (0: from the end), oldest first, with their reactions, and all profiles. */
  page(group: string, before: number, limit: number): Promise<{ items: GroupItem[]; more: boolean }>
  items(group: string, ids: string[]): Promise<GroupItem[]>
  unsent(group: string): Promise<GroupItem[]>
  markSent(group: string, ids: string[]): Promise<void>
  /** One hash per UTC day, over id, version and signature. */
  days(group: string): Promise<[day: number, hash: string][]>
  index(group: string, day: number): Promise<[id: string, v: number, sig: string][]>

  /** True when the whole file is here. */
  hasFile(group: string, id: string): Promise<boolean>
  startFile(group: string, file: { id: string; size: number }): Promise<void>
  writeChunk(group: string, id: string, index: number, data: ArrayBuffer): Promise<void>
  /** Returns the SHA-256 of the content. With `hash` set and different, deletes the file and throws. */
  finishFile(group: string, id: string, hash?: string): Promise<string>
  readChunk(group: string, id: string, index: number): Promise<ArrayBuffer | null>
  dropFile(group: string, id: string): Promise<void>
  space(): Promise<{ used: number; limit: number }>
  setSpace(limit: number): Promise<void>
}
```

- Produces: `new GroupStore(dir: string, key: Buffer)` with `close()`.

- [ ] **Step 1: Write the failing tests** with a real store in a temporary folder:

```ts
test('messages survive closing and opening')
test('nothing readable is on disk')   // search every file in the folder for the text, a name, the private key, a file's content: none
test('put keeps the newest version in any order, and reports only what changed')
test('pages go back through 250 messages without gaps or repeats')   // pages of 100: 100, 100, 50, more false at the end
test('two stores with the same items have the same days, and one edit changes exactly one day')
test('a file comes back byte for byte, with chunks written in random order')   // 2.5 MB, so the last chunk is short
test('a wrong hash deletes the file')
test('a file id cannot leave its folder')   // '../../x', 'a/b', '' and a 23-character id all throw
test('a chunk outside the announced size is refused')
test('the oldest files go first when space runs out, and messages stay')
test('leaving removes that group only')
test('half-written files are gone after a restart')
test('with another key the store starts empty and keeps the old file beside it')
```

- [ ] **Step 2: Run them.** `npx vitest run test/group-store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the store.** `groups.db` with WAL mode, tables `groups(id, record)`, `items(grp, id, author, kind, target, at, v, sig, sent, body, primary key (grp, id))`, `files(grp, id, size, at, done)` and `settings`. `record` and `body` are AES-256-GCM with their row's identity as additional data. Files live in `group-files/<group>/<id>` in chunks of 1 MB plus 28 bytes, so chunk `i` has a fixed place. Group and file IDs must match `^[A-Za-z0-9_-]{22}$`.
- [ ] **Step 4: Implement `groups.ts`.** The key is 32 random bytes in `groups.key`, sealed with `safeStorage` like `account.bin`. If it cannot be opened, or it does not fit the database, both files are renamed to `<name>.<date>.old` and a new pair is made. Calls are `groups:<name>`, registered through the existing `handle`, which checks the sender.
- [ ] **Step 5: Run the tests and `npm run check`.** Expected: PASS.
- [ ] **Step 6: Commit.** `Keep group messages and files encrypted on each PC`

---

### Task 4: Finding and proving each other

**Files:** Create `src/renderer/src/lib/group/meeting.ts`, `handshake.ts`, `test/group-handshake.test.ts`.

**Interfaces:**
- Consumes: Task 1 messages, Task 2 functions.
- Produces:

```ts
// meeting.ts
export interface MeetingEvents { hosts(ids: number[]): void; message(from: number, body: string): void; status(s: 'open' | 'closed' | 'off'): void }
export interface MeetingPoint { send(to: number, body: string): void; close(): void; retryNow(): void }
export type OpenMeeting = (code: GroupCode, as: 'host' | 'guest', events: MeetingEvents) => MeetingPoint
export const openMeeting: OpenMeeting

// handshake.ts
export type Refusal = { why: 'removed' | 'stranger' | 'full' | 'version' | 'not-creator'; roster?: Roster }
/** The guest's side. `meetHost` only proves who hosts, without revealing anything else. */
export function meetHost(context: Context, send: Send): { receive(body: string): void; host: Promise<Known> }
/** The host's side, for one guest. */
export function answerGuest(context: Context, send: Send, admit: (id: string, invited: boolean) => Promise<Refusal | null>, answer: (sdp: string) => Promise<string>): { receive(body: string): void }
export interface Known { id: string; offer(sdp: string): Promise<{ sdp: string } | Refusal> }
export interface Context { code: GroupCode; me: string; key: string; roster: Roster | null }
export type Send = (body: string) => void
```

The four messages, in order. Both sides use fresh X25519 keys, and everything after `knock` is sealed with the key they give:

| | From | Content |
|---|---|---|
| 1 | guest | `knock`: fresh key, protocol number |
| 2 | host | `hi`: fresh key. Sealed: host's ID and signature over both fresh keys and the group |
| 3 | guest | `offer`. Sealed: guest's ID and signature, connection offer, and for a newcomer a proof made with the code's secret (HMAC over ID and both fresh keys) |
| 4 | host | `answer`. Sealed: connection answer, or a `Refusal` |

- [ ] **Step 1: Write the failing tests:**

```ts
test('a member and a host recognise each other')
test('a newcomer with the code is admitted as invited, with a wrong secret as a stranger')
test('a newcomer accepts only the creator as host')        // another member hosting: 'not-creator'
test('a removed member gets the signed list that says so')
test('the guest sends nothing about itself to a host it does not know')   // an impostor sees only the knock
test('the meeting point reads no ID of the guest, no address and no name in the messages')
test('a replayed or changed message is refused')
test('another protocol number gives version')
test('no answer within 5 seconds gives up')
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `handshake.ts`**, then `meeting.ts`: reconnects like `Connection` (same waiting times), pings every 300 s and expects the pong within 10 s, and reconnects at once when a 10-second timer finds that more than 30 seconds passed, because then the PC was asleep. Close code 4003 gives status `off` and tries again after 10 minutes.
- [ ] **Step 4: Run them, and `meeting.ts` against the real local server:** `test('two PCs shake hands through the meeting point')` in `server/test/meeting.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** `Let group members find and recognise each other`

---

### Task 5: The group itself

**Files:** Create `src/renderer/src/lib/group/node.ts`, `link.ts` (interface only), `test/group-node.test.ts`, `test/fake-network.ts`.

**Interfaces:**
- Consumes: `GroupStorage`, `OpenMeeting`, the handshake.
- Produces:

```ts
// link.ts
export interface Link {
  send(message: LinkMessage): void
  /** Resolves when there is room for more. */
  sendPiece(piece: ArrayBuffer): Promise<void>
  on(events: { message(m: unknown): void; piece(p: ArrayBuffer): void; closed(): void }): void
  close(): void
}
export interface Rtc {
  offer(): Promise<{ sdp: string; accept(answer: string): Promise<Link>; cancel(): void }>
  answer(offer: string): Promise<{ sdp: string; link: Promise<Link> }>
}
export type LinkMessage =
  | { t: 'roster'; roster: Roster }
  | { t: 'days'; days: [number, string][] } | { t: 'index'; day: number; ids: [string, number, string][] }
  | { t: 'items'; items: GroupItem[] } | { t: 'have'; ids: string[] }
  | { t: 'online'; ids: string[] } | { t: 'bye'; why: 'stopped' | 'other-host' | 'removed' }
  | { t: 'chunk-get'; n: number; file: string; i: number } | { t: 'chunk-none'; n: number; wait: boolean }

// node.ts
export type NodePhase = 'offline' | 'looking' | 'nobody' | 'joined' | 'hosting' | 'removed' | 'full' | 'version' | 'off'
export interface NodeState { phase: NodePhase; host: string | null; online: string[]; roster: Roster | null }
export class GroupNode {
  constructor(record: GroupRecord, tools: { store: GroupStorage; meeting: OpenMeeting; rtc: Rtc; now?: () => number },
    events: { state(s: NodeState): void; items(items: GroupItem[], sent: boolean): void; record(r: GroupRecord): void })
  start(): void; close(): void; retryNow(): void
  host(): Promise<void>; stopHosting(): void
  write(item: { kind: GroupItem['kind']; body: string; target?: string; id?: string }): Promise<GroupItem>
  /** Creator only. Signs a new list, changes the code's secret, and tells everyone connected. */
  remove(member: string): Promise<void>
  links: Map<string, Link>
}
export function createGroup(name: string, server: string): Promise<GroupRecord>
export function joinGroup(code: GroupCode): Promise<GroupRecord>
/** Who keeps hosting when two do: the creator, else the lowest ID. */
export function betterHost(a: string, b: string, creator: string): string
```

- [ ] **Step 1: Write the fake network.** `fake-network.ts` has an in-memory meeting point and `Rtc` with the same rules as the real ones, `cut(a)` to drop a PC without goodbye, and `setClock(a, offset)`. Stores are real ones in temporary folders.
- [ ] **Step 2: Write the failing tests:**

```ts
test('the creator hosts, five friends join with the code, and everyone reads everyone')
test('a seventh person is told the group is full, and the list stays at 6')
test('a newcomer waits while someone else hosts, and gets in when the creator hosts')
test('a new member reads the earlier messages')
test('a message written while nobody hosts is sent when someone does')   // unsent() is empty afterwards, `at` kept
test('after a change of host, everyone has everything')
  // Ada hosts, Can writes, Ada goes offline before Deniz connects, Can hosts, Deniz connects: Deniz has it
test('an edit and a reaction made on different PCs while apart both arrive everywhere')
test('the creator hosts on opening, but not when someone else already does, and not with autoHost off')
test('a guest never hosts by itself, and the creator does not either after losing its host')
test('two hosts at the same moment: everyone ends at the creator, and no message is lost')          // focus 1
test('two hosts at the same moment without the creator: everyone ends at the lowest id')
test('a removed member is cut off at once, and refused with the old code')                          // focus 2
test('a removed member is refused by a host that was offline during the removal, after the creator was seen')
test('their earlier messages stay valid for a member who joins later')
test('the old code no longer adds anyone')
test('a host that vanishes is replaced by nobody, and its guests go back to looking')
test('a clock 5 hours ahead or behind, on a guest or the host, still gives the right order and loses nothing')   // focus 5
test('a host cannot change or invent a message of someone else')   // tampered items are dropped, the rest of the batch is kept
test('3,000 messages reach a new member in under 10 seconds, no message over 200 KB')
```

- [ ] **Step 3: Run them.** Expected: FAIL.
- [ ] **Step 4: Implement.** Exchange on every new link, the same in both directions: list first, and the newer one wins. Then `days`. For each day whose hash differs or is missing, each side sends its `index`, then pushes the items the other lacks, in batches of at most 200 KB. The receiver checks, stores, answers `have`, and a host passes on what was new to its other guests. All PCs take the time from the meeting point, so a wrong clock on one of them, host included, does not matter. The difference is kept in the record for writing offline. An unsent message that is later than the real time is set to it and signed again. A host stays at the meeting point, and when it sees another host there it runs `meetHost` with it. If `betterHost` names the other one, it says `bye`, stops hosting and joins as a guest. A host that does not answer within 5 seconds is ignored.
- [ ] **Step 5: Run them three times.** Expected: PASS each time.
- [ ] **Step 6: Commit.** `Add hosting, joining, members and message exchange for groups`

---

### Task 6: Files between PCs

**Files:** Create `src/renderer/src/lib/group/files.ts`, `test/group-files.test.ts`.

**Interfaces:**
- Consumes: `GroupStorage`, `Link`, `GroupNode.links`.
- Produces:

```ts
export interface FileProgress { done: number; state: 'here' | 'loading' | 'away' | 'failed' }
export class GroupFiles {
  constructor(node: GroupNode, store: GroupStorage, me: string, changed: (id: string, p: FileProgress) => void)
  /** Copies into the store and returns what goes into the message. */
  add(file: File, progress: (done: number) => void): Promise<GroupFile>
  /** Called for every message with a file. Loads what this PC should have without asking. */
  seen(author: string, file: GroupFile): void
  load(author: string, file: GroupFile): Promise<void>
  open(file: GroupFile): Promise<Blob>
  saveAs(file: GroupFile): Promise<boolean>
}
```

- [ ] **Step 1: Write the failing tests:**

```ts
test('a picture of 3 MB reaches all five others without asking')
test('a picture of 11 MB and a zip reach only the host, and others when they ask')
test('a file is there after the sender left, through the host')
test('a file is there after the host changed, while the sender is online')
test('two people ask for one file the host is still loading: it loads once, and both get it')
test('the sender quits halfway: state is away, nothing opens, and it works when they are back')   // focus 4
test('changed content is refused and deleted')
test('a file over 2 GB is refused before reading it')
test('nothing is sent for an id that is in no message, or to someone who was removed')
test('a small picture arrives while a large file is moving')   // within 2 s in the fake network
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The receiver asks for chunks of 1 MB, at most 8 at a time over all files, pictures first. Each chunk arrives as pieces of 64 KB with an 8-byte header: request number and position. The host asks the author first, then the other guests. While it is still loading it answers `wait`, and the asker tries again after 2 seconds. `away` names the author. `saveAs` uses the existing `startSaving`, `write` and `finishSaving`.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `Send files between group members`

---

### Task 7: Real connections, and one chat view for both kinds

**Files:** Modify `lib/group/link.ts`, `lib/chat.ts`, `lib/session.ts`, `ui/Messages.tsx`, `ui/Composer.tsx`, `style.css`. Create `lib/group/session.ts`, `test/chat.test.ts`.

**Interfaces:**
- Consumes: Tasks 3 to 6.
- Produces: `webRtc: Rtc`, and in `lib/chat.ts`:

```ts
export type AnyFile = SavedFile | GroupFile
/** What the message list and the text box need. `Session` and `GroupSession` both provide it. */
export interface ChatSource {
  readonly state: { me: string; chat: Chat; loaded: boolean; connected: boolean; uploads: Upload[] }
  subscribe(listener: () => void): () => void
  send(text: string): Promise<void>; sendFile(file: File): Promise<void> | void
  edit(m: Message, text: string): Promise<void>; react(m: Message, emoji: string): Promise<void>; retrySend(m: Message): Promise<void>
  older(): void
  nameOf(id: string): string; hueOf(id: string): number
  openFile(file: AnyFile): Promise<Blob>
  /** Groups only: whether a file is on this PC, and who has to be online if not. */
  fileState?(file: AnyFile): FileProgress & { from: string }
  saveFile?(file: AnyFile): Promise<boolean>
  /** Shown while there are no messages. */
  empty: string
}
```

- Produces: `class GroupSession implements ChatSource` with `static open(record, settings)`, `close()`, `state` (also `phase`, `host`, `online`, `roster`, `notice`, `unread`), `host()`, `stopHosting()`, `remove(id)`, `setAutoHost(on)`, `leave()`, `saveProfile()`, `applySettings(settings)`, `seen()`.

- [ ] **Step 1: Write the failing tests** in `test/chat.test.ts`:

```ts
test('reactions of four people count together, and mine is marked')   // reactionList over all authors, not two
test('messages from six authors sort by time, waiting ones last')
test('six members without a chosen colour get six different ones')    // defaultHue by place in the list: 150, 250, 30, 330, 90, 200
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Generalise the chat.** `Message.author` and the keys in `Chat` become `string`, and a message's file becomes `AnyFile`. `Messages` and `Composer` take a `ChatSource` and use `nameOf` and `hueOf`, with `--own` set on each byline instead of the classes `you` and `them`. `Session` gets the few missing methods and otherwise stays as it is.
- [ ] **Step 4: Implement `webRtc`.** One `RTCPeerConnection` with two ordered channels, `chat` and `files`, the STUN server Tincan already uses, and all addresses gathered before sending, for at most 2 seconds. No channel within 15 seconds, or state `failed`, closes the link. Messages over 256 KB or that are not JSON close it too. `sendPiece` waits above 4 MB of unsent data.
- [ ] **Step 5: Implement `GroupSession`.** It joins `GroupNode`, `GroupFiles` and the store, loads pages of 100, and notifies with the group's name as title and "{name} sent a message". `unread` counts messages from others since `seen()`, which is saved in `localStorage`. The same count is added to `Session`.
- [ ] **Step 6: Run `npm test` and `npm run check`.** Expected: PASS, including the 23 old tests.
- [ ] **Step 7: Run the existing two-person app tests** (chat, call, pictures, file transfer). Expected: the same results as for 0.3.0.
- [ ] **Step 8: Commit.** `Use one chat view for groups and two-person chats`

---

### Task 8: Screens

**Files:** Create `ui/ChatMenu.tsx`, `ui/Group.tsx`, `ui/GroupSettings.tsx`. Modify `ui/App.tsx`, `ui/Start.tsx`, `ui/Conversation.tsx`, `ui/Messages.tsx` (attachments), `style.css`.

**Interfaces:**
- Consumes: `GroupSession`, `decodeCode`, `createGroup`, `joinGroup`.
- Produces: `App` holds `two: Session | null`, `groups: GroupSession[]` and the open chat's ID, which is saved in `localStorage`. All chats stay connected, whichever is open. The two-person call keeps running while another chat is open.

What each screen shows, with its exact words:

| Place | Content |
|---|---|
| Name step | As now |
| First choice | "Hi {name}. Start a group or join one." Buttons: **Start a group**, **I have a code**. Quiet: "Change name or colour", "More options" (two-person conversation, other meeting point) |
| Start a group | Field "Group name" (up to 40 characters). Note: "Your computer hosts the group, so your friends can connect while Tincan is open here. Members can see each other's IP address, so invite only people you know." Button **Start** |
| After starting | "Send your friends this code", the code, "They can join while Tincan is open on this computer." |
| I have a code | One box for both kinds. A group code then shows "Members can see each other's IP address. Join only people you know." Buttons **Join**, Back |
| Chat menu, at the top of the chat | The open chat's name, with a dot when another chat has unread messages. Lists chats with unread counts, then **New group**, **I have a code**, and for a group **Group settings** |
| Tiles | One per member, in the list's order, 2 columns from 3 members on. Note under the name: "You", "Host", "You, host", "Online" or "Offline" |
| Under the tiles | `hosting`: "You are hosting". `joined`: nothing. `looking`, `offline`: "Connecting". `nobody`: "Nobody is hosting" and **Host on this PC**. First join: "Waiting for the person who started this group. You join as soon as Tincan is open there." `removed`: "You were removed from this group. Your messages stay on this computer." and **Leave group**. `full`: "This group already has 6 people." `version`: "Update Tincan to connect to this group." `off`: "Groups are switched off right now. Your messages are safe on this computer." Gear for the app's settings at the end |
| Waiting message | "Sends when someone is hosting" |
| File not here | "{size}, on {name}'s computer" and **Save** when it can be loaded, or "Available when {name} is online" |
| Group settings | Members, each with **Remove** for the creator, and a question before removing: "Remove {name}? The invite code changes." Invite code (creator only), "Host when Tincan opens on this computer" (creator only), **Stop hosting** while hosting, "Space for group files" with what is used, **Leave group** with the question "Leave {group}? Its messages and files are deleted from this computer." For the creator it adds "Nobody can be added or removed after that." |
| All group places | A small "Beta" beside the group's name |

- [ ] **Step 1: Build `App` and `ChatMenu`**, then `Start`, `Group`, `GroupSettings` and the attachment states. Same look as now: black, tiles, colour only in names and thin outlines.
- [ ] **Step 2: Run `npm run check` and `npm test`.** Expected: PASS.
- [ ] **Step 3: Look at every row of the table** in the running app, at 980x720, 1440x900 and 420x480, with 1, 2, 3 and 6 members, a 40-character group name, 32-character names and a 60-character file name. Nothing overlaps or is cut without an ellipsis. Everything works with the keyboard alone, and the menu closes with Escape and returns the focus. Pasting the code of a group you are already in opens that group.
- [ ] **Step 4: Check the upgrade.** Start with a copy of a 0.3.0 profile that has a two-person conversation. Expected: it opens as before, and the menu offers a new group.
- [ ] **Step 5: Commit.** `Add the screens for groups`

---

### Task 9: Six real apps, and the build

**Files:** Create `scripts/groups.mjs`. Modify `.github/workflows/build.yml`, `README.md`, `package.json` (version 0.4.0, description), the spec (the approved changes), and `docs/superpowers/results/2027-01-01-hosted-groups-stage-2.md` (new).

- [ ] **Step 1: Write `scripts/groups.mjs`.** It starts the local server and six Tincan apps with their own `TINCAN_PROFILE`, drives them through their debugging port, checks the list below and stops only what it started. It finishes in about 2 minutes and runs in parts, so one part can be repeated.
- [ ] **Step 2: Run it.** Expected, with the time each takes written to the results file:
  1. One starts a group and five join with the code.
  2. Messages, an edit, a reaction and a picture reach all six.
  3. A 300 MB file reaches one other person with the same SHA-256. The host's memory grows by less than 200 MB.
  4. The host quits, another person hosts, and the four others are back within 15 seconds with everything.
  5. The creator removes one person, who sees it and cannot return with the old code.
  6. The local server is stopped: the running chat continues.
  7. During all of it, a two-person conversation still sends messages and calls.
- [ ] **Step 3: Build.** The `check` job also runs `go vet ./... && go test ./...` in `helper/` with Go from `go.mod`, so the relay from stage 1 stays tested.
- [ ] **Step 4: README.** What a group is, that the host's PC must be on, that members see each other's IP address, that some networks cannot connect, how to run your own meeting point, and how the owner of a server turns groups off.
- [ ] **Step 5: Review the whole branch**, then `npm test`, `npm run check`, `npm run dist`, and the smoke test on the packed app.
- [ ] **Step 6: Commit.** `Test groups with six apps and prepare 0.4.0`

---

### Task 10: Going live, each step with the user's word

- [ ] **Step 1: Ask, then deploy the server** to the account in `C:\Users\erely\.tincan-cloudflare`. Check that the two-person chat still connects, that `/g/` works, and that the class uses no storage. If `ratelimits` is refused, see Task 1.
- [ ] **Step 2: Try the packed app against the live server** on this PC with two profiles.
- [ ] **Step 3: Ask, then merge, push and release 0.4.0.** Check that the installed app updates itself and keeps its conversation.
- [ ] **Step 4: With a friend.** One group between two homes. This is the first real test between two people's networks, and groups stay "Beta" until at least 3 have worked.

## Not in this stage

Voice, cameras and sharing in groups (stages 3 and 4), several two-person conversations, moving hosting automatically, deleting single messages, and searching.
