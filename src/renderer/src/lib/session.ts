import type { Account, ScreenChoice, Settings } from '../../../../shared/app'
import { otherMember, type Item, type MemberId } from '../../../../shared/protocol'
import {
  LastSeen, addWaiting, applyItems, defaultHue, emptyChat, openItems, setMessageState, toggled, unreadCount,
  type Chat, type ChatSource, type Message, type MessageBody, type SavedFile, type Upload
} from './chat'
import { Call, type CallSignal, type CallStats, type EndReason, type PeerState, type Phase } from './call'
import { Connection, type Put } from './connection'
import { decryptJson, deriveKeys, encryptJson, itemContext, randomId } from './crypto'
import { playEffect, setEffects, stopLoop } from './effects'
import { DirectTransfer, FileStore, fitsOnServer, type FileSignal, type Transfer } from './files'
import { takeCall } from './one-call'
import { Mic, type MicLevel } from './mic'
import { notify } from './notify'
import { initialVoice, isMuted, micOpen, voice, type VoiceAction, type VoiceState } from './voice-state'

export interface SessionState {
  me: MemberId
  connected: boolean
  online: boolean
  replaced: boolean
  chat: Chat
  loaded: boolean
  uploads: Upload[]
  transfers: Transfer[]
  phase: Phase
  voice: VoiceState
  peer: PeerState
  stats: CallStats | null
  startedAt: number | null
  camera: MediaStream | null
  screen: MediaStream | null
  notice: string | null
}

const QUIET_PEER: PeerState = { muted: false, deafened: false, camera: false, screen: false }
const END_NOTICES: Partial<Record<EndReason, string>> = {
  declined: 'Call declined.', 'no-answer': 'No answer.', lost: 'The connection was lost, so the call ended.',
  failed: 'The call could not connect. One of your networks may block direct calls.'
}
const ICE_FALLBACK: RTCIceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }]

/**
 * Measured on Windows with a 200 Hz monitor: getDisplayMedia stays at 50 fps however much is requested, while
 * Electron's older call gives 60 when asked for 120. So the picture comes from there and the sound stays.
 */
async function smootherVideo(screen: MediaStream, sourceId: string, { height }: ScreenChoice) {
  if ((await window.tincan.platform()).os !== 'windows') return
  const mandatory = {
    chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxFrameRate: 120, minFrameRate: 120,
    maxWidth: Math.ceil((height * 16) / 9), maxHeight: height
  }
  const faster = await navigator.mediaDevices.getUserMedia({ video: { mandatory } as MediaTrackConstraints }).catch(() => null)
  if (!faster) return
  for (const track of screen.getVideoTracks()) { track.stop(); screen.removeTrack(track) }
  screen.addTrack(faster.getVideoTracks()[0])
}

/** Everything behind the main screen: chat, files and the call. The UI reads `state` and calls methods. */
export class Session implements ChatSource {
  state: SessionState
  /** Levels change many times a second, so they bypass `state`. */
  readonly levels = { mine: -100, theirs: -100 }
  private listeners = new Set<() => void>()
  private connection: Connection
  private files: FileStore
  private call: Call
  private mic: Mic | null = null
  private transfers = new Map<string, DirectTransfer>()
  private incoming = Promise.resolve()
  private outbox: Record<string, Put>
  private outboxKey: string
  private last: LastSeen
  readonly id = 'two'
  private output = { voice: new Audio(), sound: new Audio() }
  private playback: { shared: GainNode; stop(): void } | null = null

  private constructor(
    account: Account, private key: CryptoKey, me: MemberId, private settings: Settings
  ) {
    this.state = {
      me, connected: false, online: false, replaced: false, chat: emptyChat, loaded: false, uploads: [], transfers: [],
      phase: 'idle', voice: voice(initialVoice, { a: 'push-to-talk', on: settings.micMode === 'push-to-talk' }),
      peer: QUIET_PEER, stats: null, startedAt: null, camera: null, screen: null, notice: null
    }
    this.last = new LastSeen(account.conversation, Date.now())
    const base = `${account.server}/c/${account.conversation}`
    this.files = new FileStore(base, account.memberToken, key)
    this.outboxKey = `outbox:${account.conversation}`
    this.outbox = JSON.parse(localStorage.getItem(this.outboxKey) ?? '{}')

    this.call = new Call(me, (s) => void this.signal(s), async () => {
      const response = await fetch(`${base}/ice`, {
        headers: { Authorization: `Bearer ${account.memberToken}` }, signal: AbortSignal.timeout(5000)
      }).catch(() => null)
      return response?.ok ? (await response.json()).iceServers : ICE_FALLBACK
    }, {
      phase: (phase, reason) => void this.phaseChanged(phase, reason),
      peer: (peer) => this.peerChanged(peer),
      stats: (stats) => this.set({ stats }),
      relayUsage: (bytes) => this.connection.relayUsage(bytes)
    })

    this.connection = new Connection(account.server, account.conversation, account.memberToken, {
      status: (connected) => this.set(connected ? { connected } : { connected, online: false }),
      hello: (hello, first) => {
        this.set({ me: hello.you, online: hello.online })
        if (first) for (const put of Object.values(this.outbox)) this.connection.put(put)
      },
      items: (message) => void this.inOrder(async () => {
        const opened = await openItems(key, message.items)
        for (const item of message.items) this.settle(item)
        if (message.reason !== 'history') this.announce(message.items)
        this.set({
          loaded: true,
          chat: applyItems(this.state.chat, opened, { history: message.reason === 'history', more: message.more })
        })
        const { me, chat } = this.state
        if (message.reason === 'history' && (chat.names[me] !== this.settings.name || (chat.hues[me] ?? null) !== this.settings.hue)) void this.saveProfile()
      }),
      refused: (id) => {
        this.forget(id)
        this.set({ chat: setMessageState(this.state.chat, id, 'failed') })
      },
      presence: (online) => this.set({ online }),
      signal: (from, body) => void this.inOrder(async () => {
        if (from === this.state.me) return
        const signal = await decryptJson<CallSignal | FileSignal>(key, body, `signal:${from}`)
        if (signal.k.startsWith('file-')) await this.fileSignal(signal as FileSignal)
        else await this.call.receive(signal as CallSignal)
      }),
      replaced: () => { this.call.hangUp(); this.set({ replaced: true, connected: false }) }
    })
  }

  static async open(account: Account, settings: Settings) {
    const { contentKey } = await deriveKeys(account.secret)
    const session = new Session(account, contentKey, account.me, settings)
    await session.restoreWaiting()
    session.applySettings(settings)
    session.connection.open()
    window.addEventListener('online', session.retry)
    navigator.mediaDevices.addEventListener('devicechange', session.retryOutput)
    return session
  }

  close() {
    this.call.hangUp()
    for (const transfer of this.transfers.values()) transfer.stop()
    this.connection.close()
    window.removeEventListener('online', this.retry)
    navigator.mediaDevices.removeEventListener('devicechange', this.retryOutput)
  }

  private retry = () => this.connection.retryNow()
  private retryOutput = () => this.routeSound()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private set(change: Partial<SessionState>) {
    this.state = { ...this.state, ...change }
    this.listeners.forEach((l) => l())
  }
  notice(text: string | null) { this.set({ notice: text }) }

  /** Decryption is asynchronous, so incoming work is queued to keep its order. */
  private inOrder(work: () => Promise<void>) {
    return (this.incoming = this.incoming.then(work).catch((error) => console.warn('incoming', error)))
  }
  private async signal(s: CallSignal | FileSignal) {
    // Encryption may finish out of order, so sending is queued too.
    this.outgoing = this.outgoing.then(async () => {
      this.connection.signal(await encryptJson(this.key, s, `signal:${this.state.me}`))
    })
    await this.outgoing
  }
  private outgoing = Promise.resolve()

  // ---- chat ----

  private async put(id: string, kind: Item['kind'], value: unknown, target?: string) {
    const body = await encryptJson(this.key, value, itemContext({ id, kind, author: this.state.me }))
    const put: Put = { t: 'put', id, kind, target, body }
    this.outbox[id] = put
    this.saveOutbox()
    this.connection.put(put)
  }
  private settle(item: Item) {
    if (this.outbox[item.id]?.body === item.body) this.forget(item.id)
  }
  private forget(id: string) {
    delete this.outbox[id]
    this.saveOutbox()
  }
  private saveOutbox() { localStorage.setItem(this.outboxKey, JSON.stringify(this.outbox)) }

  /** Shows messages that were written offline before the app was closed. */
  private async restoreWaiting() {
    for (const put of Object.values(this.outbox).filter((p) => p.kind === 'msg')) {
      const value = await decryptJson<MessageBody>(this.key, put.body, itemContext({ ...put, author: this.state.me })).catch(() => null)
      if (value) this.showWaiting(put.id, value)
      else this.forget(put.id)
    }
  }
  private showWaiting(id: string, body: MessageBody) {
    const message: Message = { ...body, id, author: this.state.me, at: Date.now(), edited: false, state: 'waiting' }
    this.set({ chat: addWaiting(this.state.chat, message) })
  }

  async send(text: string, file?: MessageBody['file']) {
    const id = randomId()
    this.showWaiting(id, { text, file })
    await this.put(id, 'msg', { text, file })
  }
  async edit(message: Message, text: string) {
    await this.put(message.id, 'msg', { text, file: message.file })
  }
  async retrySend(message: Message) {
    this.set({ chat: setMessageState(this.state.chat, message.id, 'waiting') })
    await this.put(message.id, 'msg', { text: message.text, file: message.file })
  }
  async react(message: Message, emoji: string) {
    const { me, chat } = this.state
    const list = toggled(chat.reactions[message.id]?.[me] ?? [], emoji)
    this.set({
      chat: { ...chat, reactions: { ...chat.reactions, [message.id]: { ...chat.reactions[message.id], [me]: list } } }
    })
    await this.put(`r:${message.id}:${me}`, 'react', list, message.id)
  }
  /** Sends the name and colour from the settings to the other person. */
  async saveProfile() {
    const { name, hue } = this.settings
    await this.put(`p:${this.state.me}`, 'profile', { name, hue })
  }
  older() {
    const oldest = this.state.chat.messages.find((m) => m.state === 'sent')
    if (oldest) this.connection.history(oldest.at)
  }

  get theirHue() { return this.state.chat.hues[otherMember(this.state.me)] ?? defaultHue(otherMember(this.state.me)) }
  get myHue() { return this.settings.hue ?? defaultHue(this.state.me) }
  get name() { return this.theirName ?? 'Them' }
  get unread() { return unreadCount(this.state.chat, this.state.me, this.last.at) }
  seen() { if (this.last.look(this.state.chat)) this.set({}) }
  nameOf(id: string) { return id === this.state.me ? this.settings.name : this.theirName ?? 'Them' }
  hueOf(id: string) { return id === this.state.me ? this.myHue : this.theirHue }
  get waitingNote() { return this.state.connected ? '' : 'Sends when you are back online' }
  get empty() {
    return `Nothing said yet. ${this.theirName ? `Write to ${this.theirName} below.` : 'Send the invite code from Settings, then write something for them to find.'}`
  }
  get theirName() { return this.state.chat.names[otherMember(this.state.me)] ?? null }

  private announce(items: Item[]) {
    const fresh = items.filter((i) => i.kind === 'msg' && i.author !== this.state.me && i.editedAt === null)
    if (!fresh.length) return
    if (!document.hasFocus()) {
      playEffect('message')
      this.notify(this.theirName ?? 'Tincan', fresh.length === 1 ? 'Sent you a message' : `Sent you ${fresh.length} messages`)
    }
  }
  private notify(title: string, body: string) {
    if (!this.settings.notifications) return
    notify(this.id, title, body)
  }

  // ---- files ----

  async sendFile(file: File) {
    if (!fitsOnServer(file.size)) return this.sendDirect(file)
    const upload: Upload = { id: randomId(), name: file.name, done: 0 }
    const update = (change: Partial<Upload> | null) => this.set({
      uploads: change
        ? this.state.uploads.map((u) => (u.id === upload.id ? { ...u, ...change } : u))
        : this.state.uploads.filter((u) => u.id !== upload.id)
    })
    this.set({ uploads: [...this.state.uploads, upload] })
    try {
      const saved = await this.files.upload(file, (done) => update({ done }))
      update(null)
      await this.send('', saved)
    } catch (error) {
      update({ error: (error as Error).message })
    }
  }
  dismissUpload(id: string) { this.set({ uploads: this.state.uploads.filter((u) => u.id !== id) }) }
  openFile(file: SavedFile) { return this.files.open(file) }

  private sendDirect(file: File) {
    if (!this.state.online) {
      return this.notice('Files over 50 MB go straight to the other computer, so you both need to be online.')
    }
    this.addTransfer({ id: randomId(), name: file.name, size: file.size, outgoing: true, done: 0, state: 'offered' }, file)
  }
  private addTransfer(info: Transfer, file: File | null) {
    this.set({ transfers: [...this.state.transfers, info] })
    this.transfers.set(info.id, new DirectTransfer(info, file, (s) => void this.signal(s), (next) => {
      if (next.state === 'finished' && !next.outgoing) playEffect('done')
      this.set({ transfers: this.state.transfers.map((t) => (t.id === next.id ? next : t)) })
    }))
  }
  acceptTransfer(id: string) { void this.transfers.get(id)?.accept() }
  closeTransfer(id: string) {
    this.transfers.get(id)?.stop()
    this.transfers.delete(id)
    this.set({ transfers: this.state.transfers.filter((t) => t.id !== id) })
  }
  private async fileSignal(s: FileSignal) {
    if (s.k !== 'file-offer') return this.transfers.get(s.id)?.receive(s)
    this.addTransfer({ id: s.id, name: String(s.name), size: Number(s.size), outgoing: false, done: 0, state: 'offered' }, null)
    if (!document.hasFocus()) this.notify(this.theirName ?? 'Tincan', `Wants to send you ${s.name}`)
  }

  // ---- call ----

  startCall() {
    if (!this.state.online) return
    this.set({ notice: null })
    this.call.start()
  }
  acceptCall() { this.call.accept() }
  declineCall() { this.call.decline() }
  hangUp() { this.call.hangUp() }

  private async phaseChanged(phase: Phase, reason?: EndReason) {
    const before = this.state.phase
    const wasTalking = before === 'active' || before === 'reconnecting'
    this.set({ phase, ...(reason && END_NOTICES[reason] ? { notice: END_NOTICES[reason] } : {}) })
    const taken = phase !== 'idle' && phase !== 'ringing'
    if (taken && !this.callOver) this.callOver = takeCall(() => this.call.hangUp())
    if (!taken) { this.callOver?.(); this.callOver = null }

    if (phase === 'ringing') {
      playEffect('ring', true)
      this.notify(this.theirName ?? 'Tincan', 'Is calling you')
    } else if (phase === 'calling') playEffect('calling', true)
    else stopLoop()

    if (phase === 'reconnecting') playEffect('lost')
    if (phase === 'connecting') await this.startMic()
    if (phase === 'active' && !wasTalking) {
      playEffect('join')
      this.set({ startedAt: Date.now() })
      this.hear()
    }
    if (phase === 'idle') {
      if (wasTalking) playEffect('leave')
      this.stopMedia()
    }
  }

  private async startMic() {
    try {
      const mic = await Mic.start(this.settings)
      if (this.call.phase === 'idle') return mic.stop()
      this.mic = mic
      mic.onLevel = (level: MicLevel) => { this.levels.mine = level.open ? level.db : -100 }
      mic.onProblem = (problem) => this.notice(problem)
      this.applyVoice()
      await this.call.setVoice(mic.track)
    } catch {
      this.notice('Your microphone could not be opened. You can hear the call, but they cannot hear you.')
    }
  }

  private hear() {
    const { voice: theirVoice, screenSound } = this.call.remote
    const context = new AudioContext()
    const shared = context.createGain()
    const boosted = context.createMediaStreamDestination()
    context.createMediaStreamSource(screenSound).connect(shared).connect(boosted)
    // Chromium delivers a remote track to Web Audio only while some element also plays it.
    const pull = new Audio()
    pull.muted = true
    pull.srcObject = screenSound
    this.output.voice.srcObject = theirVoice
    this.output.sound.srcObject = boosted.stream
    for (const audio of [pull, this.output.voice, this.output.sound]) void audio.play().catch(() => {})

    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    context.createMediaStreamSource(theirVoice).connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples)
      const level = Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length)
      this.levels.theirs = level > 0 ? 20 * Math.log10(level) : -100
    }, 50)
    this.playback = { shared, stop: () => { clearInterval(timer); pull.srcObject = null; void context.close() } }
    this.routeSound()
  }

  private routeSound() {
    if (this.playback) this.playback.shared.gain.value = this.settings.sharedVolume
    for (const audio of [this.output.voice, this.output.sound]) {
      audio.volume = this.settings.outputVolume
      audio.muted = this.state.voice.deafened
      void audio.setSinkId(this.settings.speakerId).catch(() => audio.setSinkId(''))
    }
  }

  private stopMedia() {
    this.mic?.stop()
    this.mic = null
    this.playback?.stop()
    this.playback = null
    this.levels.mine = this.levels.theirs = -100
    this.output.voice.srcObject = this.output.sound.srcObject = null
    for (const stream of [this.state.camera, this.state.screen]) stream?.getTracks().forEach((t) => t.stop())
    this.set({ camera: null, screen: null, peer: QUIET_PEER, stats: null, startedAt: null })
  }

  get remote() { return this.call.remote }
  private callOver: (() => void) | null = null

  // ---- mute, deafen, push-to-talk ----

  act(action: VoiceAction) {
    const before = this.state.voice
    const next = voice(before, action)
    this.set({ voice: next })
    this.applyVoice()
    this.routeSound()
    if (next.deafened !== before.deafened) playEffect(next.deafened ? 'deafen' : 'undeafen')
    else if (next.muted !== before.muted) playEffect(next.muted ? 'mute' : 'unmute')
  }
  private applyVoice() {
    this.mic?.allow(micOpen(this.state.voice))
    if (this.mic) this.mic.track.enabled = !isMuted(this.state.voice)
    this.tellPeer()
  }
  private tellPeer() {
    const { voice: v, camera, screen } = this.state
    this.call.setState({ muted: isMuted(v), deafened: v.deafened, camera: !!camera, screen: !!screen })
  }
  private peerChanged(peer: PeerState) {
    const before = this.state.peer
    if (peer.screen !== before.screen) playEffect(peer.screen ? 'share-start' : 'share-stop')
    this.set({ peer })
  }

  // ---- camera and screen ----

  async toggleCamera() {
    if (this.state.camera) return this.stopCamera()
    try {
      const camera = await navigator.mediaDevices.getUserMedia({
        video: {
          deviceId: this.settings.cameraId ? { ideal: this.settings.cameraId } : undefined,
          width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }
        }
      })
      if (this.state.phase === 'idle') return camera.getTracks().forEach((t) => t.stop())
      camera.getVideoTracks()[0].onended = () => void this.stopCamera()
      this.set({ camera })
      await this.call.setCamera(camera.getVideoTracks()[0])
      this.tellPeer()
    } catch {
      this.notice('No camera could be opened. Another app may be using it.')
    }
  }
  private async stopCamera() {
    this.state.camera?.getTracks().forEach((t) => { t.onended = null; t.stop() })
    this.set({ camera: null })
    this.tellPeer()
    await this.call.setCamera(null)
  }

  async shareScreen(sourceId: string, choice: ScreenChoice) {
    await window.tincan.chooseScreen(sourceId, choice.sound)
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { max: Math.ceil((choice.height * 16) / 9) }, height: { max: choice.height }, frameRate: { ideal: choice.fps, max: choice.fps }
        },
        // Leaves out the call itself, so they do not hear their own voice come back.
        audio: choice.sound && {
          restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2
        } as MediaTrackConstraints
      })
      if (choice.fps === 60) await smootherVideo(screen, sourceId, choice)
      if (this.state.phase === 'idle') return screen.getTracks().forEach((t) => t.stop())
      this.state.screen?.getTracks().forEach((t) => t.stop())
      screen.getVideoTracks()[0].onended = () => void this.stopScreen()
      this.set({ screen })
      await this.call.setScreen(screen, choice)
      this.tellPeer()
      playEffect('share-start')
    } catch {
      this.notice(choice.sound
        ? 'Screen sharing could not start. Try again without sound.'
        : 'Screen sharing could not start. Check that Tincan is allowed to record the screen.')
    }
  }
  async stopScreen() {
    this.state.screen?.getTracks().forEach((t) => { t.onended = null; t.stop() })
    this.set({ screen: null })
    this.tellPeer()
    playEffect('share-stop')
    await this.call.setScreen(null)
  }

  // ---- settings ----

  applySettings(settings: Settings) {
    const modeChanged = (settings.micMode === 'push-to-talk') !== this.state.voice.pushToTalk
    this.settings = settings
    setEffects(settings.effectsVolume, settings.speakerId)
    this.routeSound()
    if (modeChanged) this.act({ a: 'push-to-talk', on: settings.micMode === 'push-to-talk' })
    this.mic?.update(settings).catch(() => this.notice('That microphone could not be opened.'))
  }
}
