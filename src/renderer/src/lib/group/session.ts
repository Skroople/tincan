import type { ScreenChoice, Settings } from '../../../../../shared/app'
import type { GroupItem, GroupRecord } from '../../../../../shared/group'
import {
  LastSeen, applyItems, emptyChat, messageBody, newest, placeHue, toggled, unreadCount,
  type AnyFile, type Chat, type ChatSource, type Message, type MessageBody, type OpenItem, type Upload
} from '../chat'
import { openCamera, openScreen, screenProblem } from '../capture'
import { randomId } from '../crypto'
import { playEffect, setEffects } from '../effects'
import { notify } from '../notify'
import { Mic } from '../mic'
import { carry, takeCall } from '../one-call'
import { SharedSound } from '../shared-sound'
import { Voices } from '../voices'
import { isMuted, micOpen, type VoiceAction } from '../voice-state'
import { Typing, nameParts } from '../words'
import { GroupCall, noCall, type CallEnd, type GroupCallState } from './call'
import { GroupFiles, groupFile, type FileProgress } from './files'
import { webRtc } from './link'
import { openMeeting } from './meeting'
import { GroupNode, type NodeState, type NodeTools } from './node'
import { videoRtc } from './video-rtc'
import { voiceRtc } from './voice-rtc'

export interface GroupState extends NodeState {
  me: string
  chat: Chat
  loaded: boolean
  uploads: Upload[]
  /** Who is writing right now. */
  typing: string[]
  files: Record<string, FileProgress>
  notice: string | null
  autoHost: boolean
  call: GroupCallState
  /** On the host's PC: the upload limit lowers the quality right now. */
  limited: boolean
}

const PAGE = 100
const SHOWN = 300
const FILE_PROBLEMS: Record<string, string> = {
  'too-big': 'Files in groups can be up to 2 GB.', 'no-space': 'This is larger than the space for group files.'
}

/** Everything behind one group's screen. The same as `Session` for a two-person chat. */
export class GroupSession implements ChatSource {
  state: GroupState
  private listeners = new Set<() => void>()
  private node: GroupNode
  private files: GroupFiles
  readonly call: GroupCall
  private voices = new Voices()
  private sharedSound = new SharedSound()
  private stopLimited: () => void
  private mic: Mic | null = null
  private myLevel = -100
  /** Set while this person is in the call. */
  private callOver: (() => void) | null = null
  private callHost = ''
  private wasIn = false
  private last: LastSeen
  private arrived: GroupItem[] = []
  private telling: ReturnType<typeof setTimeout> | undefined
  private naming = false
  private writing = new Typing(() => this.node.typing(), (typing) => this.set({ typing }))
  readonly waitingNote = 'Sends when someone is hosting'

  private constructor(public record: GroupRecord, private settings: Settings, private tools: NodeTools) {
    this.state = {
      me: record.me, chat: emptyChat, loaded: false, typing: [], uploads: [], files: {}, notice: null, autoHost: record.autoHost,
      phase: record.removed ? 'removed' : 'offline', host: null, online: [], roster: record.roster, call: noCall, limited: false
    }
    this.last = new LastSeen(this.id, (tools.now ?? Date.now)() + record.clock)
    this.node = new GroupNode(record, tools, {
      state: (s) => { this.set(s); this.call?.nodeChanged(); void this.saveProfile() },
      items: (items, sent) => this.received(items, sent),
      typing: (id) => this.writing.sees(id),
      record: (next) => { this.record = next; this.set({ autoHost: next.autoHost }) }
    })
    this.files = new GroupFiles(this.node, tools.store, this.id,
      (id, progress) => this.set({ files: { ...this.state.files, [id]: progress } }))
    this.call = new GroupCall(this.node, {
      rtc: voiceRtc, mic: () => this.openMic(), hear: (id, track, aloud) => this.voices.set(id, track, aloud),
      video: { rtc: videoRtc, carrier: window.tincan.video, room: this.id }, screenSound: (stream) => this.sharedSound.play(stream)
    }, {
      state: (call) => this.callChanged(call),
      started: (by) => {
        playEffect('ring')
        if (this.settings.notifications) notify(this.id, this.name, `${this.nameOf(by)} started a call`)
      },
      joined: () => playEffect('join'), left: () => playEffect('leave'), ended: (why) => this.callEnded(why),
      screenTaken: (by) => this.notice(`${this.nameOf(by)} is already sharing a screen.`),
      videoFailed: () => this.notice('Video could not connect. You can still talk.')
    })
    this.stopLimited = window.tincan.video.onLimited(({ room, limited }) => { if (room === this.id) this.set({ limited }) })
    setEffects(settings.effectsVolume, settings.speakerId)
    if (settings.micMode === 'push-to-talk') this.call.act({ a: 'push-to-talk', on: true })
  }

  static async open(record: GroupRecord, settings: Settings,
    tools: NodeTools = { store: window.tincan.groups, meeting: openMeeting, rtc: webRtc }) {
    const session = new GroupSession(record, settings, tools)
    await session.load(0)
    session.node.start()
    window.addEventListener('pagehide', session.close)
    return session
  }

  close = () => {
    window.removeEventListener('pagehide', this.close)
    clearTimeout(this.telling)
    this.writing.close()
    this.call.close()
    this.stopLimited()
    carry(this.id, 0)
    this.voices.close()
    this.node.close()
    this.files.close()
  }
  /** Deletes the group from this PC. */
  async leave() {
    this.close()
    this.last.forget()
    await this.tools.store.leave(this.id)
  }

  get id() { return this.record.code.group }
  get name() { return this.state.roster?.name ?? 'New group' }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private set(change: Partial<GroupState>) {
    this.state = { ...this.state, ...change }
    this.listeners.forEach((l) => l())
  }
  notice(text: string | null) { this.set({ notice: text }) }

  // ---- hosting and members ----

  host() { return this.node.host() }
  stopHosting() { this.node.stopHosting() }
  setAutoHost(on: boolean) { return this.node.setAutoHost(on) }
  remove(member: string) { return this.node.remove(member) }

  get people() { return this.state.roster?.members ?? [] }
  nameOf(id: string) { return id === this.state.me ? this.settings.name : this.state.chat.names[id] ?? 'New member' }
  hueOf(id: string) {
    const { roster } = this.state
    const chosen = id === this.state.me ? this.settings.hue : this.state.chat.hues[id]
    return chosen ?? placeHue(roster ? [...roster.members, ...roster.removed].indexOf(id) : 0)
  }

  // ---- the call's sound ----

  /** How loud someone is right now, in dB. */
  level = (id: string) => (id === this.state.me ? this.myLevel : this.voices.level(id))

  act(action: VoiceAction) {
    const before = this.state.call.voice
    this.call.act(action)
    const now = this.state.call.voice
    if (now.deafened !== before.deafened) playEffect(now.deafened ? 'deafen' : 'undeafen')
    else if (now.muted !== before.muted) playEffect(now.muted ? 'mute' : 'unmute')
  }

  private callChanged(call: GroupCallState) {
    const { phase: before, screen } = this.state.call
    this.set({ call })
    if (call.screen?.by !== screen?.by && call.phase === 'in') playEffect(call.screen ? 'share-start' : 'share-stop')
    carry(this.id, this.call?.carrying ?? 0)
    if (!this.callOver && call.phase !== 'idle') {
      this.callHost = this.state.host ?? ''
      this.wasIn = false
      this.notice(null)
      this.callOver = takeCall(() => this.call.leave())
    }
    if (call.phase !== before && call.phase === 'in') {
      this.wasIn = true
      playEffect('join')
    }
    if (call.phase !== before && call.phase === 'reconnecting') playEffect('lost')
    this.applyVoice()
  }
  private callEnded(why: CallEnd) {
    this.callOver?.()
    this.callOver = null
    playEffect('leave')
    if (why === 'host-gone') this.notice(`${this.nameOf(this.callHost)} stopped hosting, so the call ended.`)
    if (why === 'failed') this.notice(this.wasIn ? 'The call was lost. Join again when your connection is back.' : 'The call could not connect. Try again.')
  }

  private async openMic() {
    try {
      const mic = await Mic.start(this.settings)
      this.mic = mic
      mic.onLevel = (level) => { this.myLevel = level.open ? level.db : -100 }
      mic.onProblem = (problem) => this.notice(problem)
      this.applyVoice()
      return { track: mic.track, stop: () => { mic.stop(); if (this.mic === mic) { this.mic = null; this.myLevel = -100 } } }
    } catch {
      this.notice('Your microphone could not be opened. You can hear the call, but they cannot hear you.')
      return null
    }
  }
  private applyVoice() {
    const { voice } = this.state.call
    this.mic?.allow(micOpen(voice))
    if (this.mic) this.mic.track.enabled = !isMuted(voice)
    const { outputVolume: volume, speakerId, sharedVolume: shared } = this.settings, { deafened } = voice
    this.voices.route({ volume, speakerId, deafened })
    this.sharedSound.route({ shared, volume, speakerId, deafened })
  }

  async toggleCamera() {
    if (this.state.call.cameras[this.state.me]) return this.call.setCamera(null)
    try {
      const camera = await openCamera(this.settings.cameraId)
      camera.getVideoTracks()[0].onended = () => this.call.setCamera(null)
      this.call.setCamera(camera)
    } catch {
      this.notice('No camera could be opened. Another app may be using it.')
    }
  }
  async shareScreen(sourceId: string, choice: ScreenChoice) {
    try {
      const screen = await openScreen(sourceId, choice)
      screen.getVideoTracks()[0].onended = () => this.call.setScreen(null)
      this.call.setScreen(screen, choice)
    } catch {
      this.notice(screenProblem(choice))
    }
  }

  applySettings(settings: Settings) {
    const pushToTalk = settings.micMode === 'push-to-talk'
    this.settings = settings
    setEffects(settings.effectsVolume, settings.speakerId)
    if (pushToTalk !== this.state.call.voice.pushToTalk) this.call.act({ a: 'push-to-talk', on: pushToTalk })
    this.applyVoice()
    this.mic?.update(settings).catch(() => this.notice('That microphone could not be opened.'))
    void this.saveProfile()
    this.set({})
  }
  /** Tells the group the name and colour from the settings when it has others. */
  private async saveProfile() {
    const { me, roster, loaded, phase, chat } = this.state
    const { name, hue } = this.settings
    if (this.naming || !loaded || phase === 'removed' || !roster?.members.includes(me)) return
    if (chat.names[me] === name && (chat.hues[me] ?? null) === hue) return
    this.naming = true
    const saved = await this.write({ kind: 'profile', body: JSON.stringify({ name, hue }) })
    this.naming = false
    // The settings may have changed meanwhile.
    if (saved) void this.saveProfile()
  }

  // ---- chat ----

  get empty() {
    const { phase, roster } = this.state
    if (!roster) return ''
    if (roster.members.length > 1) return 'Nothing said yet.'
    return phase === 'removed' ? '' : 'Nothing said yet. Send the invite code from Group settings to your friends.'
  }
  get unread() { return unreadCount(this.state.chat, this.state.me, this.last.at) }
  seen() { if (this.last.look(this.state.chat)) this.set({}) }

  private async load(before: number) {
    const { store } = this.tools
    const { items, more } = await store.page(this.id, before, PAGE)
    const unsent = new Set((await store.unsent(this.id)).map((i) => i.id))
    this.set({ loaded: true, chat: applyItems(this.state.chat, items.map((i) => openItem(i, unsent.has(i.id))), { history: true, more }) })
    for (const item of items) this.sawFile(item, false)
  }
  async older() {
    const { messages } = this.state.chat
    if (messages.length) await this.load(Math.min(...messages.map((m) => m.at)))
    return messages.length > 0
  }
  async everything(shown: (chat: Chat) => boolean) {
    for (let chat = emptyChat, before = 0; ;) {
      const { items, more } = await this.tools.store.page(this.id, before, 1000)
      chat = applyItems(chat, items.map((i) => openItem(i, false)), { history: true, more })
      if (!shown(chat) || !more) return true
      before = chat.messages[0].at
    }
  }

  private received(items: GroupItem[], sent: boolean) {
    const { chat, me } = this.state
    const known = new Map(chat.messages.map((m) => [m.id, m]))
    const opened = items.map((i) => openItem(i, !sent && known.get(i.id)?.state !== 'sent'))
    this.set({ chat: newest(applyItems(chat, opened), Math.max(SHOWN, chat.messages.length)) })
    for (const item of items) {
      this.sawFile(item, item.author !== me)
      if (item.kind === 'msg') this.writing.stopped(item.author)
    }
    this.arrived.push(...items.filter((i) => i.kind === 'msg' && i.author !== me && i.v === 1 && i.at > this.last.at))
    // Many messages can arrive at once after being away. They make one notification.
    if (this.arrived.length) this.telling ??= setTimeout(() => this.announce(), 300)
  }
  private announce() {
    this.telling = undefined
    const items = this.arrived.splice(0)
    if (document.hasFocus()) return
    playEffect('message')
    if (!this.settings.notifications) return
    const call = items.find((i) => nameParts((readValue(i) as MessageBody | null)?.text ?? '', this.people.map((id) => this.nameOf(id)))
      .some((part) => part.name === this.settings.name))
    if (call) return notify(this.id, this.name, `${this.nameOf(call.author)} mentioned you`)
    const one = new Set(items.map((i) => i.author)).size === 1 ? this.nameOf(items[0].author) : null
    notify(this.id, this.name, items.length === 1 ? `${one} sent a message` : one ? `${one} sent ${items.length} messages` : `${items.length} new messages`)
  }

  private async write(draft: Parameters<GroupNode['write']>[0]) {
    try {
      await this.node.write(draft)
      return true
    } catch {
      return false // Only after being removed, where the screen already says so.
    }
  }
  private async put(body: MessageBody, id?: string) { await this.write({ kind: 'msg', body: JSON.stringify(body), id }) }
  send(text: string, reply?: string) {
    this.writing.sent()
    return this.put({ text, reply })
  }
  edit({ id, file, reply }: Message, text: string) { return this.put({ text, file, reply }, id) }
  erase(message: Message) { return this.put({ text: '', deleted: true }, message.id) }
  typing() { this.writing.wrote() }
  /** Nothing fails for good in a group: what is not sent waits. */
  async retrySend() {}
  async react(message: Message, emoji: string) {
    const { me, chat } = this.state
    await this.write({ kind: 'react', target: message.id, body: JSON.stringify(toggled(chat.reactions[message.id]?.[me] ?? [], emoji)) })
  }

  // ---- files ----

  private sawFile(item: GroupItem, fresh: boolean) {
    const file = groupFile(item)
    if (file) void this.files.seen(item, file, fresh)
  }

  async sendFile(file: File) {
    const upload: Upload = { id: randomId(), name: file.name, done: 0 }
    const update = (change: Partial<Upload>) =>
      this.set({ uploads: this.state.uploads.map((u) => (u.id === upload.id ? { ...u, ...change } : u)) })
    this.set({ uploads: [...this.state.uploads, upload] })
    try {
      const saved = await this.files.add(file, (done) => update({ done: done / file.size }))
      this.dismissUpload(upload.id)
      await this.put({ text: '', file: saved })
    } catch (error) {
      // Errors of the main process arrive with its name for the call in front.
      const known = Object.keys(FILE_PROBLEMS).find((k) => (error as Error).message.includes(k))
      update({ error: known ? FILE_PROBLEMS[known] : 'This file could not be read or saved.' })
    }
  }
  dismissUpload(id: string) { this.set({ uploads: this.state.uploads.filter((u) => u.id !== id) }) }

  openFile(file: AnyFile) { return this.files.open(file as Parameters<GroupFiles['open']>[0]) }
  fileState(message: Message) {
    const { files, host, online } = this.state
    const progress = files[message.file!.id] ?? { state: 'remote' as const, done: 0 }
    // The host can pass it on when the person who sent it is not there.
    const from = progress.state === 'remote' && !online.includes(message.author) && host ? host : message.author
    return { ...progress, from: this.state.roster?.members.includes(from) ? this.nameOf(from) : null }
  }
  async saveFile(message: Message) {
    const file = message.file as Parameters<GroupFiles['open']>[0]
    const saving = await window.tincan.startSaving(file.name)
    if (!saving) return
    try {
      await this.files.load(message, file)
      for await (const chunk of this.files.read(file)) await window.tincan.write(saving, chunk)
      await window.tincan.finishSaving(saving)
      playEffect('done')
    } catch (error) {
      await window.tincan.cancelSaving(saving)
      if ((error as Error).message !== 'away') this.notice(`${file.name} could not be saved.`)
    }
  }
}

/** Members are trusted with the chat, not with the app: a value of another form than expected is not used. */
function openItem(item: GroupItem, waiting: boolean): OpenItem {
  return { item: { ...item, editedAt: item.v > 1 && item.kind === 'msg' ? item.at : null }, value: readValue(item), waiting: waiting && item.v === 1 }
}
function readValue(item: GroupItem): unknown {
  let value: unknown
  try { value = JSON.parse(item.body) } catch { return null }
  if (item.kind === 'react') return Array.isArray(value) ? value.filter((e) => typeof e === 'string' && e.length <= 16).slice(0, 50) : []
  const { name, hue } = (value ?? {}) as Record<string, unknown>
  if (item.kind === 'profile') return typeof name === 'string' && name.trim() ? { name: name.trim().slice(0, 32), hue } : null
  const body = messageBody(value)
  return body && (body.deleted ? body : { ...body, file: groupFile(item) ?? undefined })
}
