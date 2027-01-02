import { initialVoice, isMuted, voice, type VoiceAction, type VoiceState } from '../voice-state'
import type { ScreenChoice, VideoCarrier } from '../../../../../shared/app'
import { LINES, assignLines, readCallMessage, type CallMessage, type Flags, type InCall } from './call-messages'
import type { Link } from './link'
import type { GroupNode } from './node'
import { Answer, CallVideo, type VideoRtc, type VideoStatus } from './video'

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
  /** 'none': the host runs an older Tincan, which carries voices only. */
  video: 'none' | VideoStatus
  /** The cameras that are on, also this person's own. */
  cameras: Record<string, MediaStream>
  screen: { by: string; stream: MediaStream } | null
}
export const noCall: GroupCallState = {
  phase: 'idle', people: [], possible: false, voice: initialVoice, joinedAt: null, video: 'none', cameras: {}, screen: null
}
export interface GroupCallTools {
  rtc: VoiceRtc
  /** Opens the microphone. Null when there is none. */
  mic(): Promise<{ track: MediaStreamTrack; stop(): void } | null>
  /** Plays this person's voice, or stops with null. On the host's PC also while they are not in the call, silently. */
  hear(id: string, track: MediaStreamTrack | null, aloud: boolean): void
  /** `room` names this group for the program on the host's PC that passes video on. */
  video?: { rtc: VideoRtc; carrier: VideoCarrier; room: string }
  /** Plays the sound of someone else's shared screen, or stops with null. */
  screenSound?(stream: MediaStream | null): void
  now?: () => number
  /** How long to try to come back, in ms. */
  comeBack?: number
  videoRetry?: number
}
export interface GroupCallEvents {
  state(s: GroupCallState): void
  /** Someone else started a call while this PC was connected. */
  started(by: string): void
  joined(id: string): void
  left(id: string): void
  ended(why: CallEnd): void
  /** This person's sharing stopped, because someone else was first. */
  screenTaken(by: string): void
  /** Video does not connect. This person's camera and screen went off, and the voices go on. */
  videoFailed(): void
}
export type CallEnd = 'left' | 'host-gone' | 'failed'

const COME_BACK_MS = 20_000
const RETRY_MS = 1000

/** Someone in the call, as the host sees them. The host's own seat has no connection. */
interface Seat extends Flags { link: VoiceLink | null; lines: (string | null)[]; sent: (MediaStreamTrack | null)[] }
const same = (a: Flags, b: Flags) => a.muted === b.muted && a.deafened === b.deafened && a.camera === b.camera && a.screen === b.screen
const stop = (stream: MediaStream | null) => stream?.getTracks().forEach((t) => t.stop())

/**
 * One group's call on this PC. The host gives every guest a voice connection with a line for each other person and
 * puts their voices on it, also while the host is not in the call. A guest hears what the lines bring.
 */
export class GroupCall {
  state = noCall
  private closed = false
  private mic: { track: MediaStreamTrack; stop(): void } | null = null
  private heard = new Map<string, { track: MediaStreamTrack; aloud: boolean }>()
  /** Changes when this person leaves the call, so that what started before then stops. */
  private stay = 0
  private micReady = false
  private video: CallVideo | undefined
  private camera: MediaStream | null = null
  private screen: MediaStream | null = null
  private choice: ScreenChoice = { height: 1080, fps: 30, sound: false }
  /** The pictures that were on at the last look. */
  private showing = new Set<string>()
  private playing: MediaStream | null = null

  // As the host.
  private hosting = false
  private seats = new Map<string, Seat>()
  /** The latest request of each guest. */
  private asking = new Map<string, number>()
  /** What the video program knows: whose camera goes to each person, and who shares a screen. */
  private carried = new Map<string, string>()
  private carriedScreen: string | null = null

  // As a guest.
  /** The connection on which the host said that it knows calls. */
  private told: Link | null = null
  private callHost: string | null = null
  private link: VoiceLink | null = null
  private lines: (string | null)[] = []
  private tries = 0
  private trying = false
  private answer = new Answer()
  private videoAnswer = new Answer()
  /** The host passes video on. */
  private hostVideo = false
  /** What the host was told last. */
  private said: Flags | null = null
  private giveUp: ReturnType<typeof setTimeout> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined

  constructor(private node: GroupNode, private tools: GroupCallTools, private events: GroupCallEvents) {
    this.hosting = node.state.phase === 'hosting'
    this.state = { ...noCall, possible: this.hosting }
    node.call = this
    const { video } = tools
    if (video) {
      this.video = new CallVideo(video.rtc, (n, sdp) => this.hosting
        ? video.carrier.join(video.room, this.me, sdp, true)
        : this.videoAnswer.wait(n, () => this.hostLink?.send({ t: 'video-join', n, sdp })), () => this.videoChanged(), tools.videoRetry)
    }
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
    this.seats.set(this.me, { ...this.flags, link: null, lines: Array(LINES).fill(null), sent: [] })
    this.set({ phase: 'in', joinedAt: this.now() })
    this.share()
  }

  leave() { this.end('left') }

  act(action: VoiceAction) {
    this.set({ voice: voice(this.state.voice, action) })
    this.announce()
  }

  /** The call stops the stream when it is over, also at once when there is no video. */
  setCamera(stream: MediaStream | null) {
    stop(this.camera)
    this.camera = stream
    this.see()
  }
  setScreen(stream: MediaStream | null, choice = this.choice) {
    stop(this.screen)
    this.screen = stream
    this.choice = choice
    this.see()
  }

  /** The size of the shared screen as it arrives. */
  async measure() { return (await this.video?.link?.measure()) ?? null }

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
    if (m.t === 'call-joined') this.answer.got(m.n, m.sdp)
    if (m.t === 'video-joined') this.videoAnswer.got(m.n, m.sdp)
    if (m.t === 'video-no') this.videoAnswer.got(m.n, null)
    if (m.t !== 'call') return
    const link = this.hostLink!, first = this.told !== link
    this.told = link
    this.lines = m.lines
    this.hostVideo = m.video
    this.set({ possible: true })
    this.show(m.people, first)
    this.settle()
    this.see()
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
      this.grant(from, m)
      this.share()
    } else if (m.t === 'video-join') void this.seatVideo(from, m)
  }

  /** Only one person can share a screen. */
  private grant(id: string, { muted, deafened, camera, screen }: Flags) {
    const taken = [...this.seats].some(([other, seat]) => other !== id && seat.screen)
    Object.assign(this.seats.get(id)!, { muted, deafened, camera, screen: screen && !taken })
  }

  private async seatVideo(id: string, { n, sdp }: { n: number; sdp: string }) {
    const seat = this.seats.get(id), { video } = this.tools
    const answer = seat && video ? await video.carrier.join(video.room, id, sdp, false).catch((e) => { console.warn('group video', e); return null }) : null
    if (!this.seats.has(id) && video && answer) void video.carrier.leave(video.room, id)
    void this.node.links.get(id)?.send(answer ? { t: 'video-joined', n, sdp: answer } : { t: 'video-no', n }).catch(() => {})
  }

  /** Tells the video program who gets whose camera, and who shares a screen. */
  private carry() {
    const { video } = this.tools
    if (!video) return
    const { carrier, room } = video
    if (!this.seats.size) {
      if (this.carried.size) void carrier.close(room)
      this.carried.clear()
      this.carriedScreen = null
      return
    }
    for (const id of [...this.carried.keys()]) if (!this.seats.has(id)) { this.carried.delete(id); void carrier.leave(room, id) }
    for (const [id, { lines }] of this.seats) {
      const key = lines.join()
      if (this.carried.get(id) !== key) { this.carried.set(id, key); void carrier.lines(room, id, lines) }
    }
    const screen = [...this.seats].find(([, seat]) => seat.screen)?.[0] ?? null
    if (screen !== this.carriedScreen) void carrier.screen(room, (this.carriedScreen = screen))
  }

  private async seatGuest(id: string, { n, sdp, ...flags }: CallMessage & { t: 'call-join' }) {
    this.asking.set(id, n)
    const { sdp: answer, link } = await this.tools.rtc.answer(sdp)
    // They left, asked again or lost the connection meanwhile.
    if (this.closed || this.asking.get(id) !== n) return link.close()
    this.asking.delete(id)
    this.seats.get(id)?.link?.close()
    const none = Array(LINES).fill(null)
    // Someone who comes back keeps their place.
    this.seats.set(id, { muted: flags.muted, deafened: flags.deafened, camera: false, screen: false, link, lines: none, sent: [...none] })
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
    this.carry()
    this.hearOnly(new Map())
  }

  /** Puts every voice on the right lines and tells everyone who is in the call. */
  private share() {
    const voiceOf = (id: string | null) => (!id ? null : id === this.me ? this.mic?.track ?? null : this.seats.get(id)!.link!.incoming[0])
    const ids = [...this.seats.keys()]
    for (const [id, seat] of this.seats) {
      seat.lines = assignLines(seat.lines, ids.filter((x) => x !== id))
      if (!seat.link) continue
      seat.lines.forEach((other, n) => {
        const track = voiceOf(other)
        if (seat.sent[n] !== track) seat.link!.send(n, (seat.sent[n] = track))
      })
    }
    this.carry()
    const people = [...this.seats].map(([id, { muted, deafened, camera, screen }]) => ({ id, muted, deafened, camera, screen }))
    for (const [id, link] of this.node.links) {
      void link.send({ t: 'call', people, lines: this.seats.get(id)?.lines ?? Array(LINES).fill(null), video: !!this.tools.video }).catch(() => {})
    }
    const aloud = this.state.phase === 'in'
    this.hearOnly(new Map(ids.filter((id) => id !== this.me).map((id) => [id, { track: voiceOf(id)!, aloud }])))
    this.show(people, false)
    this.see()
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
      const said = (this.said = { ...this.flags, camera: false, screen: false })
      const answer = await this.answer.wait(n, () => link.send({ t: 'call-join', n, sdp, ...said }))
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
      this.see()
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
    if (!this.link || !this.state.people.some((p) => p.id === this.me)) return
    if (this.state.phase !== 'in') {
      clearTimeout(this.giveUp)
      this.set({ phase: 'in', joinedAt: this.state.joinedAt ?? this.now() })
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
    this.see()
  }

  private stopVoice() {
    this.tries++
    this.trying = false
    clearTimeout(this.retry)
    this.answer.stop()
    const { link } = this
    this.link = null
    link?.close()
    this.hearOnly(new Map())
  }

  // ---- both ----

  private get me() { return this.node.me }
  private now() { return (this.tools.now ?? Date.now)() }
  /** A picture counts as on once it can reach the others. */
  private get flags(): Flags {
    const { voice: v, phase } = this.state, video = this.video?.status === 'on'
    return {
      muted: isMuted(v) || (phase !== 'idle' && this.micReady && !this.mic), deafened: v.deafened,
      camera: video && !!this.camera, screen: video && !!this.screen
    }
  }
  /** Tells the others when something about this person changed. */
  private announce() {
    const { flags } = this, seat = this.seats.get(this.me), before = seat ?? this.said
    if (this.state.phase !== 'in' || !before || same(flags, before)) return
    if (seat) {
      this.grant(this.me, flags)
      return this.share()
    }
    this.said = flags
    this.tell({ t: 'call-state', ...flags })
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
    this.see()
    this.events.ended(why)
  }

  // ---- pictures ----

  private videoChanged() {
    if (this.video!.status === 'failed') {
      stop(this.camera)
      stop(this.screen)
      this.camera = this.screen = null
      this.events.videoFailed()
    }
    this.see()
  }

  /** After every change: connects once there is something to see, sends this person's pictures and shows the others'. */
  private see() {
    const { people, phase } = this.state, { me, video } = this
    const passed = this.hosting ? !!video : !!this.told && this.hostVideo
    if (!video || !passed || phase === 'idle') {
      stop(this.camera)
      stop(this.screen)
      this.camera = this.screen = null
    }
    const others = people.filter((p) => p.id !== me), taken = others.find((p) => p.screen)
    if (this.screen && taken) {
      stop(this.screen)
      this.screen = null
      this.events.screenTaken(taken.id)
    }
    const now = new Set(others.flatMap((p) => [...(p.camera ? [`camera ${p.id}`] : []), ...(p.screen ? [`screen ${p.id}`] : [])]))
    if (this.camera) now.add(`camera ${me}`)
    if (this.screen) now.add(`screen ${me}`)
    if (video && (phase !== 'in' || !passed)) {
      this.videoAnswer.stop()
      video.close()
    } else if (video) {
      if ([...now].some((x) => !this.showing.has(x))) video.again()
      if (now.size) video.open()
    }
    this.showing = now

    const on = others.filter((p) => p.camera).length + (this.camera ? 1 : 0)
    video?.send({ camera: this.camera, cameraLarge: on <= 2 && !this.screen && !taken, screen: this.screen, choice: this.choice })
    const link = phase === 'in' ? video?.link : null, lines = this.seats.get(me)?.lines ?? this.lines
    const cameras: Record<string, MediaStream> = this.camera ? { [me]: this.camera } : {}
    if (link) for (const { id, camera } of others) if (camera && lines.includes(id)) cameras[id] = link.cameras[lines.indexOf(id)]
    const screen = this.screen ? { by: me, stream: this.screen } : taken && link ? { by: taken.id, stream: link.screen } : null
    this.set({ video: passed ? video?.status ?? 'none' : 'none', cameras, screen })
    const sound = screen && screen.by !== me ? screen.stream : null
    if (sound !== this.playing) this.tools.screenSound?.((this.playing = sound))
    this.announce()
  }
}
