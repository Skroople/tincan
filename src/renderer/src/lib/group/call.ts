import { initialVoice, isMuted, voice, type VoiceAction, type VoiceState } from '../voice-state'
import { LINES, assignLines, readCallMessage, type CallMessage, type InCall } from './call-messages'
import type { Link } from './link'
import type { GroupNode } from './node'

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
  /** How long to try to come back, in ms. */
  comeBack?: number
}
export interface GroupCallEvents {
  state(s: GroupCallState): void
  /** Someone else started a call while this PC was connected. */
  started(by: string): void
  joined(id: string): void
  left(id: string): void
  ended(why: CallEnd): void
}
export type CallEnd = 'left' | 'host-gone' | 'failed'

const COME_BACK_MS = 20_000
const ANSWER_MS = 10_000
const RETRY_MS = 1000

/** Someone in the call, as the host sees them. The host's own seat has no connection. */
interface Seat { muted: boolean; deafened: boolean; link: VoiceLink | null; lines: (string | null)[]; sent: (MediaStreamTrack | null)[] }

/**
 * One group's call on this PC. The host gives every guest a voice connection with a line for each other person and
 * puts their voices on it, also while the host is not in the call. A guest hears what the lines bring.
 */
export class GroupCall {
  state: GroupCallState = { phase: 'idle', people: [], possible: false, voice: initialVoice, joinedAt: null }
  private closed = false
  private mic: { track: MediaStreamTrack; stop(): void } | null = null
  private heard = new Map<string, { track: MediaStreamTrack; aloud: boolean }>()
  /** Changes when this person leaves the call, so that what started before then stops. */
  private stay = 0
  private micReady = false

  // As the host.
  private hosting = false
  private seats = new Map<string, Seat>()
  /** The latest request of each guest. */
  private asking = new Map<string, number>()

  // As a guest.
  /** The connection on which the host said that it knows calls. */
  private told: Link | null = null
  private callHost: string | null = null
  private link: VoiceLink | null = null
  private lines: (string | null)[] = []
  private tries = 0
  private trying = false
  private answer: { n: number; done(sdp: string): void; fail(): void } | null = null
  private giveUp: ReturnType<typeof setTimeout> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined

  constructor(private node: GroupNode, private tools: GroupCallTools, private events: GroupCallEvents) {
    this.hosting = node.state.phase === 'hosting'
    this.state.possible = this.hosting
    node.call = this
    this.links()
  }

  // ---- what the app calls ----

  async join() {
    const { host } = this.node.state
    if (this.closed || this.state.phase !== 'idle' || !this.state.possible || !host) return
    const stay = ++this.stay
    this.callHost = host
    this.set({ phase: 'joining' })
    const mic = await this.tools.mic()
    if (stay !== this.stay) return mic?.stop()
    this.mic = mic
    this.micReady = true
    if (!this.hosting) return this.follow()
    this.seats.set(this.me, { ...this.flags, link: null, lines: [], sent: [] })
    this.set({ phase: 'in', joinedAt: this.now() })
    this.share()
  }

  leave() { this.end('left') }

  act(action: VoiceAction) {
    const before = this.flags
    this.set({ voice: voice(this.state.voice, action) })
    const { muted, deafened } = this.flags
    if (this.state.phase !== 'in' || (muted === before.muted && deafened === before.deafened)) return
    const seat = this.seats.get(this.me)
    if (seat) { Object.assign(seat, this.flags); this.share() }
    else this.tell({ t: 'call-state', ...this.flags })
  }

  close() {
    this.end('left')
    this.clearSeats()
    this.closed = true
    this.node.call = null
  }

  /** On the host's PC: how many others are in the call. */
  get carrying() { return this.seats.size - (this.seats.has(this.me) ? 1 : 0) }

  // ---- changes in the group ----

  /** The group session calls this after every change of the node's state. */
  nodeChanged() {
    if (this.closed) return
    const hosting = this.node.state.phase === 'hosting'
    if (hosting !== this.hosting) {
      this.end(hosting ? 'host-gone' : 'left')
      this.clearSeats()
      this.hosting = hosting
      this.told = null
      this.set({ possible: hosting, people: [] })
    }
    if (!hosting) this.follow()
  }

  links() {
    if (this.closed) return
    if (!this.hosting) return this.follow()
    for (const id of this.asking.keys()) if (!this.node.links.has(id)) this.asking.delete(id)
    for (const [id, seat] of this.seats) if (seat.link && !this.node.links.has(id)) this.unseat(id)
    this.share()
  }

  message(from: string, message: unknown) {
    const m = readCallMessage(message, this.node.state.roster?.members ?? [])
    if (!m || this.closed) return
    if (this.hosting) return this.fromGuest(from, m)
    if (from !== this.node.state.host) return
    if (m.t === 'call-joined' && m.n === this.answer?.n) this.answer.done(m.sdp)
    if (m.t !== 'call') return
    const link = this.hostLink!, first = this.told !== link
    this.told = link
    this.lines = m.lines
    this.set({ possible: true })
    this.show(m.people, first)
    this.settle()
  }

  // ---- as the host ----

  private fromGuest(from: string, m: CallMessage) {
    const seat = this.seats.get(from)
    if (m.t === 'call-join') void this.seatGuest(from, m).catch((e) => console.warn('group call', e))
    else if (m.t === 'call-leave') {
      this.asking.delete(from)
      this.unseat(from)
      this.share()
    } else if (m.t === 'call-state' && seat) {
      Object.assign(seat, { muted: m.muted, deafened: m.deafened })
      this.share()
    }
  }

  private async seatGuest(id: string, { n, sdp, muted, deafened }: CallMessage & { t: 'call-join' }) {
    this.asking.set(id, n)
    const { sdp: answer, link } = await this.tools.rtc.answer(sdp)
    // They left, asked again or lost the connection meanwhile.
    if (this.closed || this.asking.get(id) !== n) return link.close()
    this.asking.delete(id)
    this.seats.get(id)?.link?.close()
    const none = Array(LINES).fill(null)
    // Someone who comes back keeps their place.
    this.seats.set(id, { muted, deafened, link, lines: none, sent: [...none] })
    link.lost(() => {
      if (this.seats.get(id)?.link !== link) return
      this.unseat(id)
      this.share()
    })
    void this.node.links.get(id)?.send({ t: 'call-joined', n, sdp: answer }).catch(() => {})
    this.share()
  }

  private unseat(id: string) {
    const link = this.seats.get(id)?.link
    this.seats.delete(id)
    link?.close()
  }
  private clearSeats() {
    this.asking.clear()
    for (const id of [...this.seats.keys()]) this.unseat(id)
    this.hearOnly(new Map())
  }

  /** Puts every voice on the right lines and tells everyone who is in the call. */
  private share() {
    const voiceOf = (id: string | null) => (!id ? null : id === this.me ? this.mic?.track ?? null : this.seats.get(id)!.link!.incoming[0])
    const ids = [...this.seats.keys()]
    for (const [id, seat] of this.seats) {
      if (!seat.link) continue
      seat.lines = assignLines(seat.lines, ids.filter((x) => x !== id))
      seat.lines.forEach((other, n) => {
        const track = voiceOf(other)
        if (seat.sent[n] !== track) seat.link!.send(n, (seat.sent[n] = track))
      })
    }
    const people = [...this.seats].map(([id, { muted, deafened }]) => ({ id, muted, deafened }))
    for (const [id, link] of this.node.links) {
      void link.send({ t: 'call', people, lines: this.seats.get(id)?.lines ?? Array(LINES).fill(null) }).catch(() => {})
    }
    const aloud = this.state.phase === 'in'
    this.hearOnly(new Map(ids.filter((id) => id !== this.me).map((id) => [id, { track: voiceOf(id)!, aloud }])))
    this.show(people, false)
  }

  // ---- as a guest ----

  private get hostLink() { const { host } = this.node.state; return host ? this.node.links.get(host) : undefined }
  private tell(m: CallMessage) { void this.hostLink?.send(m).catch(() => {}) }

  /** Compares the call with the connection to the host, and takes the next step. */
  private follow() {
    const { phase, host } = this.node.state, link = this.hostLink
    if (this.told && this.told !== link) {
      this.told = null
      this.set({ possible: false, ...(this.state.phase === 'idle' ? { people: [] } : {}) })
    }
    if (this.state.phase === 'idle') return
    if (phase === 'removed') return this.end('left')
    if (phase === 'nobody' || (host && host !== this.callHost)) return this.end('host-gone')
    if (!link) return this.interrupted()
    if (this.state.phase !== 'in' && this.micReady && !this.trying && !this.link) void this.enter(link)
  }

  private async enter(link: Link) {
    const n = ++this.tries
    this.trying = true
    let offer: Awaited<ReturnType<VoiceRtc['offer']>> | undefined
    try {
      offer = await this.tools.rtc.offer(this.mic?.track ?? null)
      if (n !== this.tries) return offer.cancel()
      const { sdp } = offer
      const answer = await new Promise<string>((done, fail) => {
        const late = setTimeout(() => fail(new Error('no answer')), ANSWER_MS)
        const stop = (then: () => void) => { clearTimeout(late); this.answer = null; then() }
        this.answer = { n, done: (sdp) => stop(() => done(sdp)), fail: () => stop(() => fail(new Error('stopped'))) }
        link.send({ t: 'call-join', n, sdp, ...this.flags }).catch(fail)
      })
      const voice = await offer.accept(answer)
      if (n !== this.tries) return voice.close()
      this.link = voice
      this.trying = false
      voice.lost(() => {
        if (this.link !== voice) return
        this.interrupted()
        this.follow()
      })
      this.settle()
    } catch {
      offer?.cancel()
      if (n !== this.tries) return
      this.trying = false
      if (this.state.phase === 'joining') return this.end('failed')
      this.retry = setTimeout(() => this.follow(), RETRY_MS)
    }
  }

  /** In the call once the voice connection stands and the host lists this person. */
  private settle() {
    const mine = this.state.people.find((p) => p.id === this.me)
    if (!this.link || !mine) return
    if (this.state.phase !== 'in') {
      clearTimeout(this.giveUp)
      this.set({ phase: 'in', joinedAt: this.state.joinedAt ?? this.now() })
      const { muted, deafened } = this.flags
      if (mine.muted !== muted || mine.deafened !== deafened) this.tell({ t: 'call-state', muted, deafened })
    }
    const { incoming } = this.link
    this.hearOnly(new Map(this.lines.flatMap((id, n) => (id ? [[id, { track: incoming[n], aloud: true }]] : []))))
  }

  private interrupted() {
    // Also when it was already trying: that try went over the connection that is gone.
    this.stopVoice()
    if (this.state.phase === 'reconnecting') return
    this.set({ phase: 'reconnecting' })
    this.giveUp = setTimeout(() => this.end('failed'), this.tools.comeBack ?? COME_BACK_MS)
  }

  private stopVoice() {
    this.tries++
    this.trying = false
    clearTimeout(this.retry)
    this.answer?.fail()
    const { link } = this
    this.link = null
    link?.close()
    this.hearOnly(new Map())
  }

  // ---- both ----

  private get me() { return this.node.me }
  private now() { return (this.tools.now ?? Date.now)() }
  private get flags() {
    const { voice: v, phase } = this.state
    return { muted: isMuted(v) || (phase !== 'idle' && this.micReady && !this.mic), deafened: v.deafened }
  }
  private set(change: Partial<GroupCallState>) {
    this.state = { ...this.state, ...change }
    if (!this.closed) this.events.state(this.state)
  }

  /** `first`: what the host says on a new connection, which is no news. */
  private show(people: InCall[], first: boolean) {
    const before = this.state.people, { me } = this
    this.set({ people })
    const has = (list: InCall[], id: string) => list.some((p) => p.id === id)
    if (!first && !before.length && people.length && !has(people, me)) this.events.started(people[0].id)
    if (this.state.phase !== 'in') return
    for (const { id } of people) if (id !== me && !has(before, id)) this.events.joined(id)
    for (const { id } of before) if (id !== me && !has(people, id)) this.events.left(id)
  }

  private hearOnly(now: Map<string, { track: MediaStreamTrack; aloud: boolean }>) {
    for (const id of this.heard.keys()) if (!now.has(id)) this.tools.hear(id, null, false)
    for (const [id, { track, aloud }] of now) {
      const before = this.heard.get(id)
      if (before?.track !== track || before.aloud !== aloud) this.tools.hear(id, track, aloud)
    }
    this.heard = now
  }

  private end(why: CallEnd) {
    if (this.state.phase === 'idle') return
    this.stay++
    clearTimeout(this.giveUp)
    if (!this.hosting) {
      this.tell({ t: 'call-leave' })
      this.stopVoice()
    }
    this.mic?.stop()
    this.mic = null
    this.micReady = false
    this.callHost = null
    this.set({ phase: 'idle', joinedAt: null, people: why === 'host-gone' ? [] : this.state.people.filter((p) => p.id !== this.me) })
    if (this.seats.delete(this.me)) this.share()
    this.events.ended(why)
  }
}
