import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Connection } from '../src/renderer/src/lib/connection'

/** The server's side of each connection that was opened, oldest first. */
let sockets: Socket[] = []
class Socket {
  static OPEN = 1
  readyState = 1
  sent: { t: string; before?: number; since?: number }[] = []
  onmessage?: (e: { data: string }) => void
  onclose?: () => void
  constructor() { sockets.push(this) }
  send(text: string) { if (text !== 'ping') this.sent.push(JSON.parse(text)) }
  close() { this.readyState = 3; this.onclose?.() }
  says(message: object) { this.onmessage!({ data: JSON.stringify(message) }) }
  hello() { this.says({ t: 'hello', you: 'a', online: false, seq: 5 }) }
  page(more: boolean, ...ids: string[]) { this.says({ t: 'items', reason: 'history', more, items: ids.map((id, seq) => ({ id, seq, body: '' })) }) }
}
const got: string[] = []
const connect = () => {
  const c = new Connection('https://x', 'c', 't', {
    items: (m) => got.push(`${m.reason}: ${m.items.map((i) => i.id)}`),
    status() {}, hello() {}, refused() {}, presence() {}, signal() {}, replaced() {}
  })
  c.open()
  return c
}
beforeEach(() => { sockets = []; got.length = 0; vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket) })
afterEach(() => { vi.useRealTimers() })
const settle = () => vi.advanceTimersByTimeAsync(0)

test('pages of the history go to whoever asked for them', async () => {
  const c = connect()
  sockets[0].hello()
  sockets[0].page(true, 'newest')
  await settle()
  expect(got).toEqual(['history: newest'])
  const first = c.history(30), second = c.history(20)
  sockets[0].page(true, 'x')
  sockets[0].page(false, 'y')
  expect([(await first)!.items[0].id, (await second)!.items[0].id, (await second)!.more]).toEqual(['x', 'y', false])
  expect(got.length).toBe(1)
})

test('a lost connection answers everyone who waits for a page', async () => {
  const c = connect()
  sockets[0].hello()
  sockets[0].page(true, 'newest')
  const waiting = c.history(30)
  sockets[0].close()
  expect(await waiting).toBe(null)
  expect(await c.history(30)).toBe(null)
  await vi.advanceTimersByTimeAsync(600)
  sockets[1].hello()
  expect(sockets[1].sent).toEqual([{ t: 'sync', since: 5 }])
  const again = c.history(30)
  sockets[1].page(false, 'z')
  expect((await again)!.items[0].id).toBe('z')
})

test('when the connection ends before the first page, the next one asks for it again', async () => {
  connect()
  sockets[0].hello()
  sockets[0].close()
  await vi.advanceTimersByTimeAsync(600)
  sockets[1].hello()
  expect(sockets[1].sent).toEqual([{ t: 'history', before: 0 }])
  sockets[1].page(false, 'newest')
  await settle()
  expect(got).toEqual(['history: newest'])
})
