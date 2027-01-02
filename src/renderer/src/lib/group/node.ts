import {
  MAX_GROUP_NAME, MAX_ITEM_CHARS, MAX_MEMBERS, type GroupCode, type GroupItem, type GroupRecord, type GroupStorage, type Roster
} from '../../../../../shared/group'
import { randomId } from '../crypto'
import { answerGuest, knock, type Context, type Known, type Refusal } from './handshake'
import {
  newItemId, newMember, newer, profileId, reactionId, signItem, signRoster, validItem, validRoster
} from './identity'
import type { FileMessage, Link, LinkMessage, Rtc } from './link'
import { onWake, type MeetingPoint, type OpenMeeting } from './meeting'

/**
 * `nobody`: no one hosts, or a newcomer waits for the creator. `unreachable`: the networks do not let the two PCs
 * connect. `stranger`: the code was replaced. `off`: the server's owner switched groups off.
 */
export type NodePhase =
  | 'offline' | 'looking' | 'nobody' | 'joined' | 'hosting' | 'unreachable' | 'removed' | 'full' | 'version' | 'stranger' | 'off'
export interface NodeState { phase: NodePhase; host: string | null; online: string[]; roster: Roster | null }
export interface NodeTools {
  store: GroupStorage
  meeting: OpenMeeting
  rtc: Rtc
  now?: () => number
  /** How long a host may take to answer, in ms. */
  patience?: number
}
export interface NodeEvents {
  state(s: NodeState): void
  /** New or changed, from anyone. `sent` is false while only this PC has them. */
  items(items: GroupItem[], sent: boolean): void
  record(r: GroupRecord): void
  /** Another member is writing. */
  typing(id: string): void
}
/** What moves files. See files.ts. */
export interface FileHooks {
  message(from: string, m: FileMessage): void
  piece(from: string, p: ArrayBuffer): void
  links(): void
  /** A message was edited or deleted, so it may have lost its file. */
  replaced(old: GroupItem, now: GroupItem): void
}
/** What runs the call. See call.ts. `links` is called when connections come or go. */
export interface CallHooks { message(from: string, m: unknown): void; links(): void }
export interface Draft { kind: GroupItem['kind']; body: string; target?: string; id?: string }

const PATIENCE_MS = 5000
const BATCH_BYTES = 180 * 1024
const INDEX_PART = 1000
const encoder = new TextEncoder()

/** Who keeps hosting when two do: the creator, else the lowest ID. Every PC decides the same. */
export const betterHost = (a: string, b: string, creator: string) => (a === creator ? a : b === creator ? b : a < b ? a : b)

export async function createGroup(name: string, server: string): Promise<GroupRecord> {
  const { me, key } = await newMember()
  const code: GroupCode = { group: randomId(), creator: me, secret: randomId(), server }
  const roster = await signRoster(key, {
    group: code.group, v: 1, name: name.trim().slice(0, MAX_GROUP_NAME), creator: me, members: [me], removed: []
  })
  return { code, me, key, roster, autoHost: true, removed: false, clock: 0 }
}
export async function joinGroup(code: GroupCode): Promise<GroupRecord> {
  return { code, ...(await newMember()), roster: null, autoHost: false, removed: false, clock: 0 }
}

/**
 * One group on this PC. It either hosts, and the others are connected to it, or it is a guest and looks for the host.
 * Everything that changes the group runs one after another in `inOrder`.
 */
export class GroupNode {
  state: NodeState
  readonly links = new Map<string, Link>()
  files: FileHooks | null = null
  call: CallHooks | null = null

  private role: 'guest' | 'host' = 'guest'
  private meeting: MeetingPoint | null = null
  /** Hosts at the meeting point, by connection. */
  private hosts: number[] = []
  /** The hosts it is asking now. */
  private asked: number[] = []
  private doors = new Map<number, ReturnType<typeof knock>>()
  private guests = new Map<number, ReturnType<typeof answerGuest>>()
  /** Changes when what is being tried is no longer wanted. */
  private turn = 0
  private busy = false
  private again: ReturnType<typeof setTimeout> | undefined
  /** The creator's PC hosts by itself only once after Tincan opened. */
  private settledIn = false
  private greeted: Link | null = null
  private waiting = new Set<string>()
  private indexes = new WeakMap<Link, Map<number, [string, number, string][]>>()
  private lastAt = 0
  private line: Promise<unknown> = Promise.resolve()
  private stopWatching = () => {}
  private ended = false

  constructor(private record: GroupRecord, private tools: NodeTools, private events: NodeEvents) {
    this.state = { phase: record.removed ? 'removed' : 'offline', host: null, online: [], roster: record.roster }
  }

  private get code() { return this.record.code }
  private get group() { return this.record.code.group }
  get me() { return this.record.me }
  private get roster() { return this.record.roster }
  private get context(): Context { const { code, me, key, roster } = this.record; return { code, me, key, roster } }
  private get patience() { return this.tools.patience ?? PATIENCE_MS }
  private get hostLink() { return this.role === 'guest' && this.state.host ? this.links.get(this.state.host) : undefined }
  /** The meeting point's time, so that a wrong clock on one PC does not put messages in the wrong place. */
  private now() { return Math.round((this.tools.now ?? Date.now)() + this.record.clock) }

  // ---- what the app calls ----

  start() {
    if (this.record.removed) return
    this.stopWatching = onWake(() => {
      // Connections look open after sleeping, but the other side gave up on them.
      if (this.role === 'host') for (const [id, link] of this.links) { link.close(); this.dropped(id, link) }
      else if (this.state.host) this.look()
    })
    this.look()
  }

  close() {
    this.ended = true
    this.disconnect()
  }

  async host() {
    if (!this.roster?.members.includes(this.me) || this.record.removed || this.ended || this.role === 'host' || this.state.host) return
    this.settledIn = true
    this.enter('host')
    this.set({ phase: 'hosting', host: this.me, online: [this.me] })
    await this.inOrder(() => this.sendUnsent())
  }
  stopHosting() { if (this.role === 'host') this.look() }
  setAutoHost(autoHost: boolean) { return this.save({ autoHost }) }

  /** A new message, reaction or profile, or with the `id` of an own message its next version. */
  typing() { for (const link of this.links.values()) void this.send(link, { t: 'typing', id: this.me }) }

  write(draft: Draft): Promise<GroupItem> {
    return this.inOrder(async () => {
      if (!this.roster || this.record.removed || this.ended) throw new Error('not-a-member')
      if (draft.body.length > MAX_ITEM_CHARS) throw new Error('too-long')
      const { kind, body, target = null } = draft
      const id = draft.id ?? (kind === 'msg' ? newItemId(this.me) : kind === 'react' ? reactionId(target!, this.me) : profileId(this.me))
      const old = draft.id || kind !== 'msg' ? (await this.tools.store.items(this.group, [id]))[0] : undefined
      const item = await signItem(this.record.key, this.group,
        { id, kind, author: this.me, target, at: old?.at ?? this.nextTime(), v: (old?.v ?? 0) + 1, body })
      const sent = this.role === 'host'
      await this.tools.store.put(this.group, [item], sent)
      if (!sent) this.waiting.add(id)
      this.events.items([item], sent)
      if (old) this.files?.replaced(old, item)
      for (const link of this.links.values()) this.send(link, { t: 'items', items: [item] })
      return item
    })
  }

  /** Creator only. Changes the code's secret, so the old code adds nobody any more. */
  remove(member: string) {
    return this.inOrder(async () => {
      const { roster } = this
      if (!roster || this.me !== roster.creator || member === this.me || !roster.members.includes(member)) throw new Error('not-allowed')
      const next = await signRoster(this.record.key, {
        ...roster, v: roster.v + 1, members: roster.members.filter((m) => m !== member), removed: [...roster.removed, member]
      })
      await this.save({ code: { ...this.code, secret: randomId() } })
      if (this.hostLink) this.send(this.hostLink, { t: 'roster', roster: next })
      await this.applyRoster(next)
    })
  }

  // ---- small helpers ----

  private set(change: Partial<NodeState>) {
    this.state = { ...this.state, ...change }
    if (!this.ended) this.events.state(this.state)
  }
  private async save(change: Partial<GroupRecord>) {
    if (this.ended) return
    this.record = { ...this.record, ...change }
    this.events.record(this.record)
    await this.tools.store.save(this.record)
  }
  private inOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = this.line.then(work)
    this.line = result.catch(() => {})
    return result
  }
  private send(link: Link, message: LinkMessage) {
    // A connection that broke reports it by itself. Everything is compared again on the next one.
    return link.send(message).catch(() => {})
  }
  /** Later than everything seen so far, unless that came from a PC with a wrong clock. */
  private nextTime() {
    const now = this.now()
    this.lastAt = this.lastAt >= now && this.lastAt < now + 600_000 ? this.lastAt + 1 : now
    return this.lastAt
  }
  private async setClock(clock: number) {
    if (Number.isFinite(clock) && Math.abs(clock - this.record.clock) > 1000) await this.save({ clock: Math.round(clock) })
  }

  // ---- finding the host ----

  private disconnect() {
    this.turn++
    this.busy = false
    clearTimeout(this.again)
    if (this.ended || this.record.removed) this.stopWatching()
    this.meeting?.close()
    this.meeting = null
    this.hosts = []
    this.doors.clear()
    this.guests.clear()
    const links = [...this.links.values()]
    this.links.clear()
    for (const link of links) link.close()
    this.files?.links()
    this.call?.links()
  }

  private enter(role: 'guest' | 'host') {
    this.disconnect()
    if (this.ended) return
    this.role = role
    const mine: MeetingPoint = this.tools.meeting(this.code, role, {
      open: (hosts, clock) => {
        if (mine !== this.meeting) return
        void this.setClock(clock)
        this.guests.clear()
        this.heard(hosts)
      },
      hosts: (hosts) => { if (mine === this.meeting) this.heard(hosts) },
      message: (from, body) => {
        if (mine !== this.meeting) return
        this.doors.get(from)?.receive(body)
        if (this.role === 'host') this.guestAt(from).receive(body)
      },
      closed: (why) => {
        if (mine !== this.meeting || this.role === 'host') return
        this.turn++
        this.busy = false
        clearTimeout(this.again)
        this.set({ phase: why === 'off' ? 'off' : 'offline' })
      }
    })
    this.meeting = mine
  }

  /** Leaves whatever it does now and looks for a host as a guest. */
  private look() {
    this.enter('guest')
    this.set({ phase: 'looking', host: null, online: [] })
  }

  private heard(hosts: number[]) {
    const fresh = hosts.filter((id) => !this.hosts.includes(id))
    this.hosts = hosts
    if (this.role === 'host') for (const id of fresh) void this.compareWith(id)
    // A host that left does not answer, so there is no point in waiting for it.
    else if (!this.busy || !this.asked.some((id) => hosts.includes(id))) void this.tryHosts()
  }

  private async tryHosts() {
    const { meeting, hosts } = this
    if (!meeting || this.role !== 'guest' || this.state.host) return
    const turn = ++this.turn
    this.busy = true
    this.asked = hosts
    clearTimeout(this.again)
    if (hosts.length && ['offline', 'off', 'nobody'].includes(this.state.phase)) this.set({ phase: 'looking' })
    try {
      const found = hosts.length ? await this.firstHost(meeting, hosts) : null
      if (turn !== this.turn) return
      if (!found) this.nobody()
      else if ('why' in found) await this.refused(found)
      else await this.connect(found, turn)
    } catch {
      if (turn === this.turn) this.set({ phase: 'unreachable' })
    }
    if (turn !== this.turn) return
    this.busy = false
    if (this.hosts !== hosts) void this.tryHosts()
    else if (hosts.length) this.again = setTimeout(() => void this.tryHosts(), this.patience * 3)
  }

  private firstHost(meeting: MeetingPoint, hosts: number[]) {
    return new Promise<Known | Refusal | null>((done) => {
      let left = hosts.length
      let refusal: Refusal | null = null
      for (const id of hosts) {
        const door = knock(this.context, (body) => meeting.send(id, body), this.patience)
        this.doors.set(id, door)
        door.host
          .then((h) => { if ('offer' in h || h.why === 'removed') done(h); else refusal = h }, () => {})
          .finally(() => { if (--left === 0) done(refusal) })
      }
    })
  }

  private async connect(found: Known, turn: number) {
    const call = await this.tools.rtc.offer()
    let link: Link
    try {
      const reply = await found.offer(call.sdp)
      if (turn !== this.turn) return call.cancel()
      if ('why' in reply) {
        call.cancel()
        return await this.refused(reply)
      }
      link = await call.accept(reply.sdp)
    } catch (error) {
      call.cancel()
      throw error
    }
    await this.inOrder(() => this.applyRoster(found.roster))
    if (turn !== this.turn) return link.close()
    this.turn++
    this.busy = false
    this.settledIn = true
    this.meeting?.close()
    this.meeting = null
    this.set({ phase: 'joined', host: found.id, online: [found.id, this.me] })
    this.wire(found.id, link)
  }

  private nobody() {
    this.set({ phase: 'nobody' })
    const first = !this.settledIn
    this.settledIn = true
    if (first && this.record.autoHost && this.me === this.code.creator) void this.host()
  }

  private async refused({ why, roster }: Refusal) {
    if (why === 'removed') {
      if (await validRoster(this.code, roster) && roster!.removed.includes(this.me)) await this.inOrder(() => this.cutOff(roster!))
    } else this.set({ phase: why === 'not-creator' ? 'nobody' : why })
  }

  private async cutOff(roster: Roster) {
    await this.save({ roster, removed: true })
    this.disconnect()
    this.role = 'guest'
    this.set({ phase: 'removed', host: null, online: [], roster })
  }

  // ---- hosting ----

  private guestAt(from: number) {
    let guest = this.guests.get(from)
    if (!guest) {
      const { meeting } = this
      if (this.guests.size > 100) this.guests.clear()
      guest = answerGuest(() => this.context, (body) => meeting?.send(from, body), {
        admit: (id, invited, roster) => this.inOrder(() => this.admit(id, invited, roster)),
        answer: async (id, sdp) => {
          const call = await this.tools.rtc.answer(sdp)
          call.link.then((link) => this.inOrder(() => this.welcome(id, link)), () => {})
          return call.sdp
        }
      })
      this.guests.set(from, guest)
    }
    return guest
  }

  private async admit(id: string, invited: boolean, theirs: Roster | null): Promise<Refusal | null> {
    if (theirs) await this.applyRoster(theirs)
    const { roster } = this
    if (!roster || this.role !== 'host') return { why: 'not-creator' }
    if (roster.removed.includes(id)) return { why: 'removed', roster }
    if (roster.members.includes(id)) return null
    if (!invited) return { why: 'stranger' }
    if (this.me !== roster.creator) return { why: 'not-creator' }
    if (roster.members.length >= MAX_MEMBERS) return { why: 'full' }
    await this.applyRoster(await signRoster(this.record.key, { ...roster, v: roster.v + 1, members: [...roster.members, id] }))
    return null
  }

  private async welcome(id: string, link: Link) {
    if (this.role !== 'host' || !this.roster!.members.includes(id)) return link.close()
    this.wire(id, link)
    this.send(link, { t: 'roster', roster: this.roster! })
    this.tellOnline()
    this.send(link, { t: 'days', days: await this.tools.store.days(this.group) })
  }

  private tellOnline() {
    const ids = [this.me, ...this.links.keys()]
    this.set({ online: ids })
    for (const link of this.links.values()) this.send(link, { t: 'online', ids, now: this.now() })
  }

  /** Two PCs host: one of them stops and becomes a guest of the other. */
  private async compareWith(id: number) {
    const { meeting } = this
    if (!meeting) return
    const door = knock(this.context, (body) => meeting.send(id, body), this.patience)
    this.doors.set(id, door)
    const other = await door.host.catch(() => null)
    if (!other || meeting !== this.meeting) return
    if ('why' in other) return other.why === 'removed' ? this.refused(other) : undefined
    await this.inOrder(() => this.applyRoster(other.roster))
    if (meeting === this.meeting && other.id !== this.me && betterHost(other.id, this.me, this.code.creator) === other.id) this.look()
  }

  // ---- connected PCs ----

  private wire(id: string, link: Link) {
    const old = this.links.get(id)
    this.links.set(id, link)
    old?.close()
    link.on({
      message: (m) => {
        const { t } = (m ?? {}) as LinkMessage
        if (this.links.get(id) !== link) return
        if (t === 'chunk-get' || t === 'chunk-none') this.files?.message(id, m as FileMessage)
        // What does not fit the expected form throws and is dropped.
        else this.inOrder(() => this.received(id, link, m as LinkMessage)).catch(() => {})
      },
      piece: (p) => { if (this.links.get(id) === link) this.files?.piece(id, p) },
      closed: () => this.dropped(id, link)
    })
    this.files?.links()
    this.call?.links()
  }

  private dropped(id: string, link: Link) {
    if (this.links.get(id) !== link) return
    this.links.delete(id)
    this.files?.links()
    this.call?.links()
    if (this.role === 'host') this.tellOnline()
    else this.look()
  }

  private async received(from: string, link: Link, m: LinkMessage) {
    if (this.links.get(from) !== link) return
    // In order with the member list, which decides who counts.
    if (m.t.startsWith('call') || m.t.startsWith('video')) return this.call?.message(from, m)
    switch (m.t) {
      case 'roster': return this.applyRoster(m.roster)
      case 'online': {
        if (this.role === 'host') return
        const online = m.ids.filter((id) => this.roster?.members.includes(id))
        await this.setClock(m.now - (this.tools.now ?? Date.now)())
        this.set({ online })
        this.files?.links() // The host may be able to get a file now that it could not get before.
        if (this.greeted === link) return
        this.greeted = link
        await this.sendUnsent()
        this.send(link, { t: 'days', days: await this.tools.store.days(this.group) })
        return
      }
      case 'days': {
        const mine = new Map(await this.tools.store.days(this.group)), theirs = new Map(m.days)
        const days = new Set([...mine.keys(), ...theirs.keys()].sort((a, b) => b - a))
        for (const day of days) if (mine.get(day) !== theirs.get(day)) await this.sendIndex(link, day)
        return
      }
      case 'index': {
        const parts = this.indexes.get(link) ?? new Map<number, [string, number, string][]>()
        this.indexes.set(link, parts)
        const ids = [...(parts.get(m.day) ?? []), ...m.ids]
        if (m.more) return void parts.set(m.day, ids)
        parts.delete(m.day)
        const theirs = new Map(ids.map(([id, v, sig]) => [id, { v, sig }]))
        const missing = (await this.tools.store.index(this.group, m.day))
          .filter(([id, v, sig]) => newer({ v, sig }, theirs.get(id))).map(([id]) => id)
        // Not awaited: one slow connection must not hold up the others.
        void this.push(link, missing)
        return
      }
      case 'items': return this.receivedItems(from, link, m.items)
      case 'typing': {
        const id = this.role === 'host' ? from : m.id
        if (id === this.me || !this.roster?.members.includes(id)) return
        if (this.role === 'host') for (const [to, other] of this.links) if (to !== from) void this.send(other, { t: 'typing', id })
        return this.events.typing(id)
      }
      case 'have': {
        const sigs = new Map(m.ids.filter(([id]) => this.waiting.has(id)))
        if (!sigs.size) return
        // An edit made meanwhile has another signature and still waits.
        const items = (await this.tools.store.items(this.group, [...sigs.keys()])).filter((i) => i.sig === sigs.get(i.id))
        for (const { id } of items) this.waiting.delete(id)
        await this.tools.store.markSent(this.group, items.map((i) => i.id))
        this.events.items(items, true)
      }
    }
  }

  private async receivedItems(from: string, link: Link, items: GroupItem[]) {
    const { roster } = this
    if (!roster) return
    const now = this.now()
    const checked = await Promise.all(items.map((i) => validItem(this.group, roster, i, now)))
    // Only known fields are kept.
    const good = items.filter((_, n) => checked[n])
      .map(({ id, kind, author, target, at, v, body, sig }) => ({ id, kind, author, target, at, v, body, sig }))
    if (!good.length) return
    const old = await this.tools.store.items(this.group, good.filter((i) => i.kind === 'msg' && i.v > 1).map((i) => i.id))
    const changed = await this.tools.store.put(this.group, good, true)
    this.lastAt = Math.max(this.lastAt, ...good.map((i) => i.at))
    this.send(link, { t: 'have', ids: good.map((i) => [i.id, i.sig]) })
    if (!changed.length) return
    this.events.items(changed, true)
    for (const item of changed) {
      const before = old.find((i) => i.id === item.id)
      if (before) this.files?.replaced(before, item)
    }
    for (const [id, other] of this.links) if (id !== from) this.send(other, { t: 'items', items: changed })
  }

  private async applyRoster(roster: Roster) {
    if (this.ended || (this.roster && roster.v <= this.roster.v) || !(await validRoster(this.code, roster))) return
    if (roster.removed.includes(this.me)) return this.cutOff(roster)
    await this.save({ roster })
    this.set({ roster })
    if (this.role === 'guest') {
      if (this.state.host && !roster.members.includes(this.state.host)) this.look()
      return
    }
    for (const [id, link] of this.links) {
      this.send(link, { t: 'roster', roster })
      if (roster.members.includes(id)) continue
      link.close()
      this.dropped(id, link)
    }
  }

  // ---- exchanging messages ----

  /** Sends what was written while nobody hosted. When this PC hosts, the group has it from now on. */
  private async sendUnsent() {
    const now = this.now()
    let last = 0
    const items: GroupItem[] = []
    for (const item of await this.tools.store.unsent(this.group)) {
      // Written with a clock that was ahead.
      if (item.at > now + 1000) {
        last = Math.max(now, last + 1)
        const { sig: _, ...rest } = item
        items.push(await signItem(this.record.key, this.group, { ...rest, at: last }))
      } else {
        last = item.at
        items.push(item)
      }
    }
    if (!items.length) return
    this.lastAt = last
    const sent = this.role === 'host'
    await this.tools.store.put(this.group, items, sent)
    for (const { id } of items) if (sent) this.waiting.delete(id); else this.waiting.add(id)
    this.events.items(items, sent)
    for (const link of this.links.values()) void this.sendItems(link, items)
  }

  private async sendIndex(link: Link, day: number) {
    const ids = await this.tools.store.index(this.group, day)
    for (let i = 0; i === 0 || i < ids.length; i += INDEX_PART) {
      this.send(link, { t: 'index', day, ids: ids.slice(i, i + INDEX_PART), more: i + INDEX_PART < ids.length })
    }
  }

  private async push(link: Link, ids: string[]) {
    for (let i = 0; i < ids.length && !this.ended; i += INDEX_PART) {
      await this.sendItems(link, await this.tools.store.items(this.group, ids.slice(i, i + INDEX_PART)))
    }
  }

  private async sendItems(link: Link, items: GroupItem[]) {
    let batch: GroupItem[] = [], bytes = 0
    for (const item of items) {
      const size = encoder.encode(JSON.stringify(item)).length
      if (batch.length && bytes + size > BATCH_BYTES) {
        await this.send(link, { t: 'items', items: batch })
        batch = []
        bytes = 0
      }
      batch.push(item)
      bytes += size
    }
    if (batch.length) await this.send(link, { t: 'items', items: batch })
  }
}
