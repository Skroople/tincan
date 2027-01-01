import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ClientMessage, ServerMessage } from '../../shared/protocol'

const PORT = 8799
const URL_ = `http://127.0.0.1:${PORT}`
const token = (bytes = 32) => randomBytes(bytes).toString('base64url')
let wrangler: ChildProcess

beforeAll(async () => {
  wrangler = spawn(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'dev', '-c', 'server/wrangler.jsonc', '--port', String(PORT),
    '--persist-to', mkdtempSync(join(tmpdir(), 'tincan-')),
    '--var', 'SETUP_KEY:test-setup', '--var', 'FILE_BUDGET:3000', '--var', 'RELAY_BUDGET:1000',
    '--var', 'TURN_KEY_ID:x', '--var', 'TURN_KEY_TOKEN:x'
  ], { stdio: ['pipe', 'pipe', 'pipe'] })
  for (let i = 0; i < 120; i++) {
    if (await fetch(URL_).then(() => true, () => false)) return
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('server did not start')
}, 70_000)
afterAll(() => { wrangler.kill() })

const post = (path: string, body: unknown, headers = {}) =>
  fetch(URL_ + path, { method: 'POST', body: JSON.stringify(body), headers })

class Client {
  messages: ServerMessage[] = []
  private constructor(readonly ws: WebSocket) {
    ws.onmessage = (e) => this.messages.push(JSON.parse(e.data))
  }
  static async open(room: string, memberToken: string) {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/c/${room}/ws`, ['tincan', memberToken])
    const client = new Client(ws)
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
    return client
  }
  send(m: ClientMessage) { this.ws.send(JSON.stringify(m)) }
  async next<T extends ServerMessage['t']>(t: T): Promise<Extract<ServerMessage, { t: T }>> {
    for (let i = 0; i < 200; i++) {
      const at = this.messages.findIndex((m) => m.t === t)
      if (at >= 0) return this.messages.splice(at, 1)[0] as never
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(`no ${t}`)
  }
}

async function room() {
  const id = token(16), roomToken = token(), a = token(), b = token()
  expect((await post(`/c/${id}`, { roomToken }, { 'X-Setup-Key': 'test-setup' })).status).toBe(200)
  expect(await (await post(`/c/${id}/join`, { roomToken, memberToken: a })).json()).toEqual({ you: 'a' })
  expect(await (await post(`/c/${id}/join`, { roomToken, memberToken: b })).json()).toEqual({ you: 'b' })
  return { id, roomToken, a, b }
}

test('creating needs the setup key, and a conversation cannot be replaced', async () => {
  const id = token(16)
  expect((await post(`/c/${id}`, { roomToken: token() })).status).toBe(403)
  expect((await post(`/c/${id}`, { roomToken: token() }, { 'X-Setup-Key': 'nope' })).status).toBe(403)
  const r = await room()
  expect((await post(`/c/${r.id}`, { roomToken: token() }, { 'X-Setup-Key': 'test-setup' })).status).toBe(409)
})

test('only the right code joins, and a third person is refused', async () => {
  const r = await room()
  expect((await post(`/c/${r.id}/join`, { roomToken: token(), memberToken: token() })).status).toBe(401)
  expect((await post(`/c/${token(16)}/join`, { roomToken: token(), memberToken: token() })).status).toBe(404)
  const third = await post(`/c/${r.id}/join`, { roomToken: r.roomToken, memberToken: token() })
  expect(third.status).toBe(409)
  await expect(Client.open(r.id, token())).rejects.toBeTruthy()
})

test('taking a place back after a reinstall locks out the old device', async () => {
  const r = await room()
  const old = await Client.open(r.id, r.b)
  const memberToken = token()
  const again = await post(`/c/${r.id}/join`, { roomToken: r.roomToken, memberToken, replace: 'b' })
  expect(await again.json()).toEqual({ you: 'b' })
  await old.next('replaced')
  await expect(Client.open(r.id, r.b)).rejects.toBeTruthy()
  expect((await (await Client.open(r.id, memberToken)).next('hello')).you).toBe('b')
})

test('messages reach both, edits are for the author only, resends are not edits', async () => {
  const r = await room()
  const a = await Client.open(r.id, r.a), b = await Client.open(r.id, r.b)
  a.send({ t: 'put', id: 'message-1', kind: 'msg', body: 'one' })
  const first = (await b.next('items')).items[0]
  expect(first).toMatchObject({ id: 'message-1', author: 'a', body: 'one', editedAt: null, seq: 1 })
  await a.next('items')

  a.send({ t: 'put', id: 'message-1', kind: 'msg', body: 'one' })
  expect((await a.next('items')).items[0]).toMatchObject({ editedAt: null, seq: 1 })

  b.send({ t: 'put', id: 'message-1', kind: 'msg', body: 'hacked' })
  expect((await b.next('refused')).error).toBe('not-yours')

  a.send({ t: 'put', id: 'message-1', kind: 'msg', body: 'two' })
  const edited = (await b.next('items')).items[0]
  expect(edited).toMatchObject({ body: 'two', at: first.at, seq: 2 })
  expect(edited.editedAt).toBeGreaterThan(0)
})

test('someone who was offline gets messages, edits and reactions by sequence', async () => {
  const r = await room()
  const a = await Client.open(r.id, r.a)
  a.send({ t: 'put', id: 'message-1', kind: 'msg', body: 'one' })
  a.send({ t: 'put', id: 'message-2', kind: 'msg', body: 'two' })
  a.send({ t: 'put', id: 'message-1', kind: 'msg', body: 'one, edited' })
  a.send({ t: 'put', id: 'whatever-id', kind: 'react', target: 'message-2', body: 'heart' })
  a.send({ t: 'put', id: 'whatever-id', kind: 'react', target: 'missing-msg', body: 'heart' })
  expect((await a.next('refused')).error).toBe('no-message')

  const b = await Client.open(r.id, r.b)
  expect((await b.next('hello'))).toMatchObject({ online: true, seq: 4 })
  b.send({ t: 'sync', since: 1 })
  expect((await b.next('items')).items.map((i) => i.id)).toEqual(['message-2', 'message-1', 'r:message-2:a'])
  b.send({ t: 'history', before: 0 })
  const history = await b.next('items')
  expect(history.items.map((i) => i.id)).toEqual(['message-2', 'message-1', 'r:message-2:a'])
  expect(history.more).toBe(false)
})

test('presence and signals go to the other person', async () => {
  const r = await room()
  const a = await Client.open(r.id, r.a)
  expect((await a.next('hello')).online).toBe(false)
  const b = await Client.open(r.id, r.b)
  expect((await a.next('presence')).online).toBe(true)
  b.send({ t: 'signal', body: 'ring' })
  expect(await a.next('signal')).toEqual({ t: 'signal', from: 'b', body: 'ring' })
  b.ws.close()
  expect((await a.next('presence')).online).toBe(false)
})

test('files: members only, owner writes, 50 MB limit, oldest dropped when full', async () => {
  const r = await room()
  const call = (method: string, file: string, i: number, who: string, body?: Uint8Array<ArrayBuffer>) =>
    fetch(`${URL_}/c/${r.id}/files/${file}/${i}`, { method, body, headers: { Authorization: `Bearer ${who}` } })
  const data = new Uint8Array(1400).fill(7)

  expect((await call('PUT', 'file-one', 0, token(), data)).status).toBe(401)
  expect((await call('PUT', 'file-one', 50, r.a, data)).status).toBe(413)
  expect((await call('PUT', 'file-one', 0, r.a, new Uint8Array(1024 * 1024 + 29))).status).toBe(413)
  expect((await call('PUT', 'file-one', 0, r.a, data)).status).toBe(200)
  expect((await call('PUT', 'file-one', 1, r.b, data)).status).toBe(403)
  expect(new Uint8Array(await (await call('GET', 'file-one', 0, r.b)).arrayBuffer())).toEqual(data)
  expect((await call('PUT', 'file-two', 0, r.a, data)).status).toBe(200)
  expect((await call('PUT', 'file-three', 0, r.a, data)).status).toBe(200)
  expect((await call('GET', 'file-one', 0, r.b)).status).toBe(404)
  expect((await call('GET', 'file-two', 0, r.b)).status).toBe(200)
})

test('relay stops at the monthly budget', async () => {
  const r = await room()
  const a = await Client.open(r.id, r.a)
  a.send({ t: 'relay-usage', bytes: 2000 })
  a.send({ t: 'put', id: 'message-1', kind: 'msg', body: 'after' })
  await a.next('items')
  const ice = await fetch(`${URL_}/c/${r.id}/ice`, { headers: { Authorization: `Bearer ${r.a}` } })
  expect(await ice.json()).toEqual({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] })
})
