import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { MAX_MEETING_CHARS, MEETING_CLOSED, type FromMeeting, type ToMeeting } from '../../shared/group'
import { randomId } from '../../src/renderer/src/lib/crypto'
import { answerGuest, knock } from '../../src/renderer/src/lib/group/handshake'
import { newMember, signRoster } from '../../src/renderer/src/lib/group/identity'
import { openMeeting, type MeetingPoint } from '../../src/renderer/src/lib/group/meeting'
import { startServer } from './dev-server'

const PORT = 8797
const OFF_PORT = 8796
const address = () => randomBytes(16).toString('base64url')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
let servers: { stop(): void }[] = []

beforeAll(async () => {
  servers = await Promise.all([startServer(PORT, { SETUP_KEY: 'test-setup' }), startServer(OFF_PORT, { SETUP_KEY: 'test-setup', GROUPS: 'off' })])
}, 70_000)
afterAll(() => servers.forEach((s) => s.stop()))

class Peer {
  messages: FromMeeting[] = []
  pongs = 0
  closed: Promise<number>
  constructor(readonly ws: WebSocket) {
    ws.onmessage = (e) => { if (e.data === 'pong') this.pongs++; else this.messages.push(JSON.parse(e.data)) }
    this.closed = new Promise((r) => { ws.onclose = (e) => r(e.code) })
  }
  send(m: ToMeeting) { this.ws.send(JSON.stringify(m)) }
  async next<T extends FromMeeting['t']>(t: T, ms = 3000): Promise<Extract<FromMeeting, { t: T }>> {
    for (const end = Date.now() + ms; Date.now() < end; await wait(15)) {
      const at = this.messages.findIndex((m) => m.t === t)
      if (at >= 0) return this.messages.splice(at, 1)[0] as never
    }
    throw new Error(`no ${t}`)
  }
  async answersPing() {
    const before = this.pongs
    this.ws.send('ping')
    for (let i = 0; i < 100 && this.pongs === before; i++) await wait(20)
    return this.pongs > before
  }
}
async function meet(group: string, as: 'host' | 'guest', port = PORT) {
  const peer = new Peer(new WebSocket(`ws://127.0.0.1:${port}/g/${group}/ws?as=${as}`))
  await new Promise((ok, no) => { peer.ws.onopen = ok; peer.ws.onerror = no })
  return peer
}

test('a guest learns who hosts and the time, and talks only to the host', async () => {
  const group = address()
  const host = await meet(group, 'host')
  const { id } = await host.next('you')
  const other = await meet(group, 'guest'), guest = await meet(group, 'guest')
  const me = await guest.next('you')
  expect(me.hosts).toEqual([id])
  expect(Math.abs(me.now - Date.now())).toBeLessThan(5000)
  guest.send({ t: 'to', to: id, body: 'sealed' })
  expect(await host.next('from')).toEqual({ t: 'from', from: me.id, body: 'sealed' })
  host.send({ t: 'to', to: me.id, body: 'back' })
  expect(await guest.next('from')).toEqual({ t: 'from', from: id, body: 'back' })
  await expect(other.next('from', 300)).rejects.toThrow()
})

test('guests hear when a host arrives and leaves', async () => {
  const group = address()
  const guest = await meet(group, 'guest')
  expect((await guest.next('you')).hosts).toEqual([])
  const host = await meet(group, 'host')
  const { id, hosts } = await host.next('you')
  expect(hosts).toEqual([])
  expect((await guest.next('hosts')).hosts).toEqual([id])
  host.ws.close()
  expect((await guest.next('hosts')).hosts).toEqual([])
})

test('two hosts hear of each other and can talk', async () => {
  const group = address()
  const one = await meet(group, 'host'), two = await meet(group, 'host')
  const a = await one.next('you'), b = await two.next('you')
  expect(b.hosts).toEqual([a.id])
  expect((await one.next('hosts')).hosts).toEqual([b.id])
  two.send({ t: 'to', to: a.id, body: 'hello' })
  expect((await one.next('from')).from).toBe(b.id)
})

test('guests cannot message each other, and another group hears nothing', async () => {
  const group = address()
  const one = await meet(group, 'guest'), two = await meet(group, 'guest'), elsewhere = await meet(address(), 'host')
  const { id } = await two.next('you')
  for (const to of [id, 1, 2, 3]) one.send({ t: 'to', to, body: 'x' })
  await expect(two.next('from', 300)).rejects.toThrow()
  expect(elsewhere.messages.filter((m) => m.t === 'from')).toEqual([])
})

test('the 17th connection to a group is closed', async () => {
  const group = address()
  const peers = await Promise.all(Array.from({ length: 16 }, () => meet(group, 'guest')))
  expect(await (await meet(group, 'guest')).closed).toBe(MEETING_CLOSED.full)
  expect(await peers[0].answersPing()).toBe(true)
})

test('a message that is too long closes that connection only', async () => {
  const group = address()
  const host = await meet(group, 'host'), guest = await meet(group, 'guest')
  const { id } = await host.next('you')
  guest.send({ t: 'to', to: id, body: 'x'.repeat(MAX_MEETING_CHARS) })
  expect(await guest.closed).toBe(MEETING_CLOSED.tooLong)
  expect(await host.answersPing()).toBe(true)
  expect(host.messages.some((m) => m.t === 'from')).toBe(false)
})

test('garbage and unknown targets are ignored', async () => {
  const guest = await meet(address(), 'guest')
  for (const text of ['', '{', 'null', '[]', '{"t":"to"}', '{"t":"to","to":"1","body":1}', '{"t":"to","to":99,"body":"x"}']) guest.ws.send(text)
  guest.ws.send(new Uint8Array([1, 2, 3]))
  expect(await guest.answersPing()).toBe(true)
})

test('the address and the role are checked', async () => {
  for (const path of ['g/short/ws?as=guest', `g/${address()}/ws?as=king`, `g/${address()}`]) {
    expect((await fetch(`http://127.0.0.1:${PORT}/${path}`)).status).toBe(404)
  }
  expect((await fetch(`http://127.0.0.1:${PORT}/g/${address()}/ws?as=guest`)).status).toBe(426)
})

test('groups can be switched off, and the two-person chat still works', async () => {
  expect(await (await meet(address(), 'guest', OFF_PORT)).closed).toBe(MEETING_CLOSED.off)
  const made = await fetch(`http://127.0.0.1:${OFF_PORT}/c/${address()}`, {
    method: 'POST', body: JSON.stringify({ roomToken: 'x'.repeat(40) }), headers: { 'X-Setup-Key': 'test-setup' }
  })
  expect(made.status).toBe(200)
})

test('two PCs find each other and shake hands through the meeting point', async () => {
  const [ada, can] = [await newMember(), await newMember()]
  const code = { group: randomId(), creator: ada.me, secret: randomId(), server: `http://127.0.0.1:${PORT}` }
  const roster = await signRoster(ada.key, { group: code.group, v: 1, name: 'Friends', creator: ada.me, members: [ada.me, can.me], removed: [] })
  const clocks: number[] = []
  let gate: ReturnType<typeof answerGuest>, door: ReturnType<typeof knock> | undefined
  const host: MeetingPoint = openMeeting(code, 'host', {
    open: (_, clock) => clocks.push(clock), hosts: () => {}, closed: () => {},
    message: (from, body) => {
      gate ??= answerGuest(() => ({ code, ...ada, roster }), (b) => host.send(from, b), { admit: async () => null, answer: async (id, sdp) => `${id} ${sdp}` })
      gate.receive(body)
    }
  })
  const result = new Promise((done) => {
    const guest: MeetingPoint = openMeeting(code, 'guest', {
      open: (hosts) => hosts.length && start(hosts[0]), hosts: (hosts) => start(hosts[0]), closed: () => {}, message: (_, body) => door?.receive(body)
    })
    function start(to: number) {
      door = knock({ code, ...can, roster }, (b) => guest.send(to, b))
      void door.host.then((h) => 'offer' in h && h.offer('hello').then((r) => { guest.close(); done(r) }))
    }
  })
  expect(await result).toEqual({ sdp: `${can.me} hello` })
  expect(Math.abs(clocks[0])).toBeLessThan(5000)
  host.close()
})

test('the app hears that groups are off', async () => {
  const code = { group: randomId(), creator: '', secret: '', server: `http://127.0.0.1:${OFF_PORT}` }
  const why = await new Promise((done) => {
    const meeting = openMeeting(code, 'guest', { open: () => {}, hosts: () => {}, message: () => {}, closed: (reason) => { meeting.close(); done(reason) } })
  })
  expect(why).toBe('off')
})

// Last, because it uses up the limit of this address.
test('too many connections in a minute from one address are closed', async () => {
  const codes: Promise<number>[] = []
  for (let i = 0; i < 70; i++) {
    const peer = await meet(address(), 'guest')
    codes.push(Promise.race([peer.closed, wait(4000).then(() => 0)]))
  }
  expect(await Promise.all(codes)).toContain(MEETING_CLOSED.busy)
})
