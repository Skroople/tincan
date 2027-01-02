import { afterEach } from 'vitest'
import { GroupCall } from '../src/renderer/src/lib/group/call'
import { FakeNetwork } from './fake-network'
import { FakeVideo, stream, who } from './fake-video'
import { FakeVoice, asTrack, source } from './fake-voice'
import { group, until, type Person } from './group-people'

const callers: Caller[] = []
afterEach(() => { for (const c of callers.splice(0)) c.call.close() })

/** One person with a voice. */
export class Caller {
  call: GroupCall
  rtc: FakeVoice
  video: FakeVideo
  screenSound: string | null = null
  log: string[] = []
  heard = new Map<string, { track: MediaStreamTrack; aloud: boolean }>()
  mics = { opened: 0, stopped: 0 }
  constructor(readonly p: Person, hasMic = true, passesVideoOn = true) {
    this.rtc = new FakeVoice(() => p.pc.online)
    this.video = new FakeVideo(() => p.pc.online)
    this.call = new GroupCall(p.node, {
      rtc: this.rtc, comeBack: 1500, videoRetry: 20,
      video: passesVideoOn ? { rtc: this.video, carrier: this.video, room: 'g' } : undefined,
      screenSound: (s) => { this.screenSound = s && who(s) },
      mic: async () => {
        this.mics.opened++
        return hasMic ? { track: asTrack({ from: () => p.me }), stop: () => { this.mics.stopped++ } } : null
      },
      hear: (id, track, aloud) => { if (track) this.heard.set(id, { track, aloud }); else this.heard.delete(id) }
    }, {
      state: () => {},
      started: (by) => this.log.push(`started ${by}`),
      joined: (id) => this.log.push(`joined ${id}`),
      left: (id) => this.log.push(`left ${id}`),
      ended: (why) => this.log.push(`ended ${why}`),
      screenTaken: (by) => this.log.push(`taken by ${by}`),
      videoFailed: () => this.log.push('video failed')
    })
    p.changed = () => this.call.nodeChanged()
    callers.push(this)
  }
  get me() { return this.p.me }
  get phase() { return this.call.state.phase }
  get people() { return this.call.state.people.map((x) => x.id) }
  entry = (id: string) => this.call.state.people.find((x) => x.id === id)
  /** Whose voices come out of the speaker. A voice under the wrong name shows as such. */
  hears = () => [...this.heard].filter(([, h]) => h.aloud)
    .map(([id, h]) => (source(h.track) === id ? id : `${source(h.track)} as ${id}`)).sort()
  /** Whose camera shows under whose name. A wrong one shows as such. */
  get sees() { return Object.entries(this.call.state.cameras).map(([id, s]) => (who(s) === id ? id : `${who(s)} as ${id}`)).sort() }
  get screen() { const { screen } = this.call.state; return screen && (who(screen.stream) === `${screen.by} screen` ? screen.by : 'wrong') }
  camera() { const s = stream(this.me); this.call.setCamera(s); return s }
  share() { const s = stream(`${this.me} screen`); this.call.setScreen(s, { height: 1080, fps: 60, sound: true }); return s }
}
export const sorted = (...who: Caller[]) => who.map((c) => c.me).sort()
export const hears = (c: Caller, ...others: Caller[]) =>
  until(() => JSON.stringify(c.hears()) === JSON.stringify(sorted(...others)), `${c.p.name} hears ${others.map((o) => o.p.name)}`)
export const inCall = async (...all: Caller[]) => {
  for (const c of all) {
    await until(() => c.call.state.possible, `${c.p.name} can call`)
    await c.call.join()
    await until(() => c.phase === 'in', `${c.p.name} is in the call`)
  }
  for (const c of all) await hears(c, ...all.filter((o) => o !== c))
}
export const callers3 = async (net = new FakeNetwork()) => (await group(net)).map((p) => new Caller(p))
