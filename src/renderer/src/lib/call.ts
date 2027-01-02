import type { ScreenChoice } from '../../../../shared/app'
import type { MemberId } from '../../../../shared/protocol'

export type CallSignal =
  | { k: 'ring'; call: string } | { k: 'accept'; call: string } | { k: 'decline'; call: string } | { k: 'end'; call: string }
  | { k: 'sdp'; call: string; sdp: RTCSessionDescriptionInit } | { k: 'ice'; call: string; c: RTCIceCandidateInit }
  | { k: 'restart'; call: string }

export type Phase = 'idle' | 'calling' | 'ringing' | 'connecting' | 'active' | 'reconnecting'
/** What one side tells the other about itself during a call. */
export interface PeerState { muted: boolean; deafened: boolean; camera: boolean; screen: boolean }
export interface CallStats { relayed: boolean; ping: number | null; width: number; height: number; fps: number }
export type EndReason = 'ended' | 'declined' | 'no-answer' | 'lost' | 'failed'

export interface CallEvents {
  phase(phase: Phase, reason?: EndReason): void
  peer(state: PeerState): void
  stats(stats: CallStats): void
  relayUsage(bytes: number): void
}
export interface RemoteMedia { voice: MediaStream; camera: MediaStream; screen: MediaStream; screenSound: MediaStream }

const RING_MS = 45_000
const GIVE_UP_MS = 45_000
const RETRY_MS = 5000
const STATS_MS = 2000
const MBPS = 1_000_000
// The order of the media lines. Both sides rely on it, and it never changes during a call.
const [VOICE, CAMERA, SCREEN, SCREEN_SOUND] = [0, 1, 2, 3]
const SILENT_PEER: PeerState = { muted: false, deafened: false, camera: false, screen: false }

/** Two people can press call at the same moment. Then the call from member "a" is the one that counts. */
export const ringWins = (me: MemberId, phase: Phase): 'answer' | 'ignore' | 'ring' =>
  phase === 'calling' ? (me === 'b' ? 'answer' : 'ignore') : phase === 'idle' ? 'ring' : 'ignore'

/** Mbps at 30 and at 60 fps. */
const SCREEN_MBPS = { 480: [1.5, 2.5], 720: [4, 6], 1080: [8, 12], 1440: [14, 20], 2160: [25, 40] } as const

/** What sharing with this choice sends, in Mbps. */
export const screenMbps = ({ height, fps }: ScreenChoice) => SCREEN_MBPS[height][fps === 60 ? 1 : 0]

export function screenLimits(choice: ScreenChoice, relayed: boolean) {
  const height = relayed && choice.height > 1080 ? 1080 : choice.height
  return { scale: choice.height / height, maxBitrate: screenMbps({ ...choice, height }) * MBPS, maxFramerate: choice.fps }
}

/** Full-quality stereo for shared sound. Opus is mono and low bitrate unless the SDP asks for more. */
export function stereoSound(sdp: string, line: number) {
  const sections = sdp.split(/(?=^m=)/m)
  const at = line + 1 // the part before the first m= line comes first
  if (sections[at]?.startsWith('m=audio')) {
    sections[at] = sections[at].replace(/(a=fmtp:\d+ minptime=[^\r\n]*)/, (line) =>
      line.includes('stereo=1') ? line : `${line};stereo=1;sprop-stereo=1;maxaveragebitrate=192000`)
  }
  return sections.join('')
}

/** Hardware codecs first: H.265 is the one that reaches 2160p60. */
function preferredCodecs() {
  const rank = ['video/H265', 'video/H264', 'video/VP9', 'video/VP8']
  const score = (c: RTCRtpCodec) => {
    const at = rank.indexOf(c.mimeType)
    const high = c.sdpFmtpLine?.includes('profile-level-id=64') ? 0 : 0.5
    return (at < 0 ? rank.length : at) + high
  }
  return (RTCRtpReceiver.getCapabilities('video')?.codecs ?? []).toSorted((a, b) => score(a) - score(b))
}

export class Call {
  phase: Phase = 'idle'
  remote: RemoteMedia = this.emptyMedia()
  private id = ''
  private caller = false
  private pc: RTCPeerConnection | null = null
  private channel: RTCDataChannel | null = null
  private early: RTCIceCandidateInit[] = []
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private tracks: (MediaStreamTrack | null)[] = [null, null, null, null]
  private screenChoice: ScreenChoice = { height: 1080, fps: 60, sound: false }
  private state: PeerState = SILENT_PEER
  private relayed = false
  private relayBytes = 0

  constructor(
    private me: MemberId,
    private signal: (s: CallSignal) => void,
    private iceServers: () => Promise<RTCIceServer[]>,
    private events: CallEvents
  ) {}

  private emptyMedia(): RemoteMedia {
    return { voice: new MediaStream(), camera: new MediaStream(), screen: new MediaStream(), screenSound: new MediaStream() }
  }

  // ---- ringing ----

  start() {
    if (this.phase !== 'idle') return
    this.id = crypto.randomUUID()
    this.caller = true
    this.setPhase('calling')
    this.signal({ k: 'ring', call: this.id })
    this.after('ring', RING_MS, () => { this.signal({ k: 'end', call: this.id }); this.finish('no-answer') })
  }

  accept() {
    if (this.phase !== 'ringing') return
    this.caller = false
    this.setPhase('connecting')
    this.signal({ k: 'accept', call: this.id })
    this.giveUpLater()
  }

  decline() {
    if (this.phase !== 'ringing') return
    this.signal({ k: 'decline', call: this.id })
    this.finish('ended')
  }

  hangUp() {
    if (this.phase === 'idle') return
    if (this.channel?.readyState === 'open') this.channel.send('"bye"')
    this.signal({ k: 'end', call: this.id })
    this.finish('ended')
  }

  async receive(s: CallSignal) {
    if (s.k === 'ring') {
      const answer = ringWins(this.me, this.phase)
      if (answer === 'ignore') return
      this.clear()
      this.id = s.call
      this.setPhase('ringing')
      if (answer === 'answer') this.accept()
      else this.after('ring', RING_MS + 5000, () => this.finish('no-answer'))
      return
    }
    if (s.call !== this.id || this.phase === 'idle') return
    switch (s.k) {
      case 'accept':
        if (this.phase !== 'calling') return
        this.setPhase('connecting')
        this.giveUpLater()
        await this.connect()
        return this.offer()
      case 'decline': return this.finish('declined')
      case 'end': return this.finish(this.phase === 'ringing' ? 'no-answer' : 'ended')
      case 'restart': return this.caller ? this.offer(true) : undefined
      case 'sdp': return this.describe(s.sdp)
      case 'ice':
        if (this.pc?.remoteDescription) await this.pc.addIceCandidate(s.c).catch(() => {})
        else this.early.push(s.c)
    }
  }

  // ---- connection ----

  private async connect() {
    const call = this.id
    const iceServers = await this.iceServers()
    if (this.pc || call !== this.id) return
    const pc = (this.pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' }))
    pc.onicecandidate = (e) => { if (e.candidate) this.signal({ k: 'ice', call, c: e.candidate.toJSON() }) }
    pc.onconnectionstatechange = () => this.connectionChanged()
    pc.ontrack = (e) => {
      const line = pc.getTransceivers().indexOf(e.transceiver)
      const { voice, camera, screen, screenSound } = this.remote
      ;[voice, camera, screen, screenSound][line]?.addTrack(e.track)
    }
    const channel = (this.channel = pc.createDataChannel('state', { negotiated: true, id: 0 }))
    channel.onopen = () => this.sendState()
    channel.onmessage = (e) => {
      const message = JSON.parse(e.data)
      if (message === 'bye') this.finish('ended')
      else this.events.peer({ ...SILENT_PEER, ...message })
    }
    if (this.caller) {
      for (const kind of ['audio', 'video', 'video', 'audio']) pc.addTransceiver(kind, { direction: 'sendrecv' })
      await this.prepareSenders()
    }
  }

  private async prepareSenders() {
    const transceivers = this.pc!.getTransceivers()
    for (const line of [CAMERA, SCREEN]) transceivers[line].setCodecPreferences(preferredCodecs())
    for (const [line, t] of transceivers.entries()) {
      t.direction = 'sendrecv'
      await t.sender.replaceTrack(this.tracks[line])
    }
  }

  private async offer(restart = false) {
    const pc = this.pc
    if (!pc) return
    if (restart) {
      pc.setConfiguration({ ...pc.getConfiguration(), iceServers: await this.iceServers() })
      // An unanswered offer would block a new one.
      if (pc.signalingState === 'have-local-offer') await pc.setLocalDescription({ type: 'rollback' })
    }
    const offer = await pc.createOffer({ iceRestart: restart })
    const sdp = { type: 'offer' as const, sdp: stereoSound(offer.sdp!, SCREEN_SOUND) }
    await pc.setLocalDescription(sdp)
    this.signal({ k: 'sdp', call: this.id, sdp })
  }

  private async describe(remote: RTCSessionDescriptionInit) {
    if (remote.type === 'offer') {
      await this.connect()
      const pc = this.pc
      if (!pc) return
      await pc.setRemoteDescription(remote)
      await this.prepareSenders()
      const answer = await pc.createAnswer()
      const sdp = { type: 'answer' as const, sdp: stereoSound(answer.sdp!, SCREEN_SOUND) }
      await pc.setLocalDescription(sdp)
      this.signal({ k: 'sdp', call: this.id, sdp })
    } else if (this.pc?.signalingState === 'have-local-offer') {
      await this.pc.setRemoteDescription(remote)
    }
    for (const c of this.early.splice(0)) await this.pc?.addIceCandidate(c).catch(() => {})
    await this.applyLimits()
  }

  private connectionChanged() {
    const state = this.pc?.connectionState
    if (state === 'connected') {
      this.cancel('give-up')
      this.cancel('retry')
      this.setPhase('active')
      if (!this.timers.has('stats')) this.measure()
    } else if ((state === 'disconnected' || state === 'failed') && this.phase === 'active') {
      this.setPhase('reconnecting')
      this.giveUpLater()
      this.retry()
    }
  }

  private retry() {
    if (this.caller) void this.offer(true).catch(() => {})
    else this.signal({ k: 'restart', call: this.id })
    this.after('retry', RETRY_MS, () => this.retry())
  }

  private giveUpLater() {
    this.after('give-up', GIVE_UP_MS, () => this.finish(this.phase === 'reconnecting' ? 'lost' : 'failed'))
  }

  // ---- what we send ----

  setVoice(track: MediaStreamTrack | null) { return this.setTrack(VOICE, track) }

  setCamera(track: MediaStreamTrack | null) { return this.setTrack(CAMERA, track) }

  async setScreen(stream: MediaStream | null, choice?: ScreenChoice) {
    if (choice) this.screenChoice = choice
    const video = stream?.getVideoTracks()[0] ?? null
    if (video) video.contentHint = this.screenChoice.fps === 60 ? 'motion' : 'detail'
    await this.setTrack(SCREEN, video)
    await this.setTrack(SCREEN_SOUND, stream?.getAudioTracks()[0] ?? null)
  }

  setState(state: PeerState) {
    this.state = state
    this.sendState()
  }
  private sendState() {
    if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify(this.state))
  }

  private async setTrack(line: number, track: MediaStreamTrack | null) {
    this.tracks[line] = track
    await this.pc?.getTransceivers()[line]?.sender.replaceTrack(track)
    await this.applyLimits()
  }

  private async applyLimits() {
    const screen = screenLimits(this.screenChoice, this.relayed)
    const limits: RTCRtpEncodingParameters[] = [
      { maxBitrate: 64_000, priority: 'high', networkPriority: 'high' },
      { maxBitrate: 2.5 * MBPS, maxFramerate: 30 },
      { maxBitrate: screen.maxBitrate, maxFramerate: screen.maxFramerate, scaleResolutionDownBy: screen.scale },
      { maxBitrate: 192_000 }
    ]
    for (const [line, t] of (this.pc?.getTransceivers() ?? []).entries()) {
      const params = t.sender.getParameters()
      if (!params.encodings?.length) continue
      Object.assign(params.encodings[0], limits[line])
      await t.sender.setParameters(params).catch((e) => console.warn('limits', line, e))
    }
  }

  // ---- measuring ----

  private async measure() {
    const report = await this.pc?.getStats()
    if (!report) return
    const all = [...report.values()]
    const pair = all.find((r) => r.type === 'transport' && r.selectedCandidatePairId)
    const selected = pair && report.get(pair.selectedCandidatePairId)
    const mine = selected && report.get(selected.localCandidateId)
    const theirs = selected && report.get(selected.remoteCandidateId)

    if (selected) {
      const relayed = mine?.candidateType === 'relay' || theirs?.candidateType === 'relay'
      if (relayed !== this.relayed) {
        this.relayed = relayed
        await this.applyLimits()
      }
      // Counts both directions on our own relay leg, so the monthly total errs on the high side.
      const bytes = mine?.candidateType === 'relay' ? selected.bytesSent + selected.bytesReceived : 0
      if (bytes > this.relayBytes) this.events.relayUsage(bytes - this.relayBytes)
      this.relayBytes = bytes
    }
    const screenId = this.pc?.getTransceivers()[SCREEN]?.receiver.track.id
    const video = all.find((r) => r.type === 'inbound-rtp' && r.trackIdentifier === screenId)
    const ping = selected?.currentRoundTripTime
    this.events.stats({
      relayed: this.relayed, ping: ping === undefined ? null : Math.round(ping * 1000),
      width: video?.frameWidth ?? 0, height: video?.frameHeight ?? 0, fps: Math.round(video?.framesPerSecond ?? 0)
    })
    if (this.pc) this.after('stats', STATS_MS, () => void this.measure())
  }

  // ---- ending ----

  private finish(reason: EndReason) {
    this.clear()
    this.setPhase('idle', reason)
  }

  private clear() {
    for (const name of [...this.timers.keys()]) this.cancel(name)
    this.pc?.close()
    this.pc = null
    this.channel = null
    this.early = []
    this.tracks = [null, null, null, null]
    this.remote = this.emptyMedia()
    this.relayed = false
    this.relayBytes = 0
    this.id = ''
  }

  private setPhase(phase: Phase, reason?: EndReason) {
    if (phase === 'connecting') this.cancel('ring')
    this.phase = phase
    this.events.phase(phase, reason)
  }
  private after(name: string, ms: number, run: () => void) {
    this.cancel(name)
    this.timers.set(name, setTimeout(run, ms))
  }
  private cancel(name: string) {
    clearTimeout(this.timers.get(name))
    this.timers.delete(name)
  }
}
