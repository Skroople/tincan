import { afterEach, expect, test } from 'vitest'
import { GroupCall } from '../src/renderer/src/lib/group/call'
import { joinGroup } from '../src/renderer/src/lib/group/node'
import { FakeNetwork } from './fake-network'
import { FakeVoice, asTrack, source } from './fake-voice'
import { group, have, person, phase, until, wait, type Person } from './group-people'

const callers: Caller[] = []
afterEach(() => { for (const c of callers.splice(0)) c.call.close() })

/** One person with a voice. */
class Caller {
  call: GroupCall
  rtc: FakeVoice
  log: string[] = []
  heard = new Map<string, { track: MediaStreamTrack; aloud: boolean }>()
  mics = { opened: 0, stopped: 0 }
  constructor(readonly p: Person, hasMic = true) {
    this.rtc = new FakeVoice(() => p.pc.online)
    this.call = new GroupCall(p.node, {
      rtc: this.rtc, comeBack: 1500,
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
      ended: (why) => this.log.push(`ended ${why}`)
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
}
const sorted = (...who: Caller[]) => who.map((c) => c.me).sort()
const hears = (c: Caller, ...others: Caller[]) =>
  until(() => JSON.stringify(c.hears()) === JSON.stringify(sorted(...others)), `${c.p.name} hears ${others.map((o) => o.p.name)}`)
const inCall = async (...all: Caller[]) => {
  for (const c of all) {
    await until(() => c.call.state.possible, `${c.p.name} can call`)
    await c.call.join()
    await until(() => c.phase === 'in', `${c.p.name} is in the call`)
  }
  for (const c of all) await hears(c, ...all.filter((o) => o !== c))
}
const callers3 = async (net = new FakeNetwork()) => (await group(net)).map((p) => new Caller(p))

test('six people hear exactly the other five', async () => {
  const all = (await group(new FakeNetwork(), ['Ada', 'Can', 'Deniz', 'Ece', 'Filiz', 'Gül'])).map((p) => new Caller(p))
  await inCall(...all)
  expect(all[0].call.carrying).toBe(5)
  for (const c of all) expect(c.people).toEqual(all.map((x) => x.me))
})

test('the microphone opens only for people in the call', async () => {
  const [ada, can] = await callers3()
  await inCall(ada)
  await until(() => can.people.length === 1, 'Can sees the call')
  expect(can.mics).toEqual({ opened: 0, stopped: 0 })
  await can.call.join()
  await until(() => can.phase === 'in', 'in')
  expect(can.mics).toEqual({ opened: 1, stopped: 0 })
  can.call.leave()
  expect(can.mics).toEqual({ opened: 1, stopped: 1 })
  expect(can.phase).toBe('idle')
  await until(() => ada.people.length === 1, 'Ada sees it')
})

test('the others are told once that a call started', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await callers3(net)
  await inCall(ada, can)
  await until(() => deniz.people.length === 2, 'Deniz sees both')
  expect([ada, can, deniz].map((c) => c.log.filter((l) => l.startsWith('started')))).toEqual([[], [`started ${ada.me}`], [`started ${ada.me}`]])
  const ece = new Caller(await person('Ece', await joinGroup(ada.p.record.code), net))
  await until(() => ece.people.length === 2, 'Ece sees the call')
  expect(ece.log).toEqual([])
})

test('the host is told when a guest starts a call', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(can)
  await until(() => deniz.people.length === 1, 'Deniz sees it')
  expect(ada.log).toEqual([`started ${can.me}`])
  expect(deniz.log).toEqual([`started ${can.me}`])
  expect(can.log).toEqual([])
})

test('someone who leaves frees a line for the next', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await callers3(net)
  await inCall(ada, can, deniz)
  const elif = new Caller(await person('Elif', await joinGroup(ada.p.record.code), net))
  const line = can.heard.get(ada.me)!.track, freed = can.heard.get(deniz.me)!.track
  deniz.call.leave()
  await hears(can, ada)
  await until(() => elif.call.state.possible, 'Elif can call')
  await elif.call.join()
  await hears(can, ada, elif)
  await hears(elif, ada, can)
  expect(can.heard.get(ada.me)!.track).toBe(line)
  expect(can.heard.get(elif.me)!.track).toBe(freed)
  expect(can.log.slice(-2)).toEqual([`left ${deniz.me}`, `joined ${elif.me}`])
})

test('the host leaves the call and the others go on', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  ada.call.leave()
  await hears(can, deniz)
  await hears(deniz, can)
  expect(ada.phase).toBe('idle')
  expect(ada.call.carrying).toBe(2)
  expect(ada.hears()).toEqual([])
  expect([...ada.heard.keys()].sort()).toEqual(sorted(can, deniz))
  await ada.call.join()
  await hears(ada, can, deniz)
  await hears(can, ada, deniz)
})

test('mute and deafen reach everyone', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  can.call.act({ a: 'toggle-mute' })
  await until(() => deniz.entry(can.me)?.muted, 'Deniz sees the mute')
  expect(deniz.entry(can.me)!.deafened).toBe(false)
  can.call.act({ a: 'toggle-deafen' })
  await until(() => deniz.entry(can.me)?.deafened, 'Deniz sees the deafen')
  ada.call.act({ a: 'toggle-mute' })
  await until(() => can.entry(ada.me)?.muted, 'Can sees the host muted')
})

test('after a short break the person is back, still muted', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  can.call.act({ a: 'toggle-mute' })
  can.p.pc.cut()
  can.rtc.cut()
  await until(() => can.phase === 'reconnecting', 'reconnecting')
  await until(() => !deniz.people.includes(can.me), 'the others see it')
  can.p.pc.reconnect()
  await until(() => can.phase === 'in', 'back in the call')
  await hears(can, ada, deniz)
  await hears(deniz, ada, can)
  expect(deniz.people.filter((id) => id === can.me)).toHaveLength(1)
  expect(deniz.entry(can.me)!.muted).toBe(true)
  expect(can.mics).toEqual({ opened: 1, stopped: 0 })
  expect(can.log.some((l) => l.startsWith('ended'))).toBe(false)
})

test('a break that lasts too long ends the call for that person', async () => {
  const [ada, can] = await callers3()
  await inCall(ada, can)
  can.p.pc.cut()
  can.rtc.cut()
  await until(() => can.phase === 'idle', 'ended')
  expect(can.log.at(-1)).toBe('ended failed')
  expect(can.mics.stopped).toBe(1)
})

test('when the host is gone the call ends for everyone, and another host can carry a new one', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  ada.call.close()
  ada.p.node.close()
  for (const c of [can, deniz]) {
    await until(() => c.phase === 'idle', `${c.p.name} is out`)
    expect(c.log.filter((l) => l.startsWith('ended'))).toEqual(['ended host-gone'])
    expect(c.mics).toEqual({ opened: 1, stopped: 1 })
    expect(c.hears()).toEqual([])
  }
  await phase(can.p, 'nobody')
  await can.p.node.host()
  await phase(deniz.p, 'joined')
  expect(deniz.phase).toBe('idle')
  await inCall(can, deniz)
})

test('a host who stops hosting ends the call', async () => {
  const [ada, can] = await callers3()
  await inCall(ada, can)
  ada.p.node.stopHosting()
  await until(() => can.phase === 'idle' && ada.phase === 'idle', 'both are out')
  expect(can.log.at(-1)).toBe('ended host-gone')
  expect(ada.mics.stopped).toBe(1)
  expect(ada.call.carrying).toBe(0)
  expect(ada.rtc.open).toBe(0)
})

test('a removed person is cut off at once', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  await ada.p.node.remove(can.me)
  await hears(ada, deniz)
  await hears(deniz, ada)
  await until(() => can.phase === 'idle', 'Can is out')
  expect(deniz.people).toEqual([ada.me, deniz.me])
  expect(can.hears()).toEqual([])
  expect(can.mics.stopped).toBe(1)
  expect(ada.rtc.open).toBe(1)
})

test('without a microphone you listen, and show as muted', async () => {
  const [a, c] = await group(new FakeNetwork(), ['Ada', 'Can'])
  const ada = new Caller(a), can = new Caller(c, false)
  await inCall(ada)
  await until(() => can.call.state.possible, 'possible')
  await can.call.join()
  await hears(can, ada)
  await until(() => ada.entry(can.me)?.muted, 'shows as muted')
  expect(can.phase).toBe('in')
})

test('with a host that does not know calls, nothing is sent', async () => {
  const [a, c] = await group(new FakeNetwork(), ['Ada', 'Can'])
  const can = new Caller(c)
  await a.say('hi')
  await have([a, c], 'hi')
  expect(can.call.state.possible).toBe(false)
  await can.call.join()
  expect(can.phase).toBe('idle')
  expect(can.mics.opened).toBe(0)
})

test('only a broken voice connection is mended alone', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  const phases = can.p.phases.length
  can.rtc.cut()
  await until(() => can.phase === 'in' && can.hears().length === 2, 'mended')
  await hears(can, ada, deniz)
  await hears(ada, can, deniz)
  expect(can.p.phases.length).toBe(phases)
})

test('leaving while joining leaves nothing behind', async () => {
  const [ada, can] = await callers3()
  await inCall(ada)
  await until(() => can.call.state.possible, 'possible')
  const joining = can.call.join()
  can.call.leave()
  await joining
  await wait(50)
  expect(can.phase).toBe('idle')
  expect(can.mics.opened).toBe(can.mics.stopped)
  expect(ada.people).toEqual([ada.me])
  expect(can.rtc.open).toBe(0)
  await can.call.join()
  await hears(can, ada)
})
