import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { GroupItem, GroupRecord } from '../shared/group'
import { GroupStore } from '../src/main/group-store'

const MB = 1024 * 1024
const DAY = 86_400_000
const START = Date.UTC(2027, 0, 1)
const group = randomBytes(16).toString('base64url')
const fileId = () => randomBytes(16).toString('base64url')
const key = randomBytes(32)
let dir: string, store: GroupStore
const stores: GroupStore[] = []
const open = (at = dir, k = key) => { const s = new GroupStore(at, k); stores.push(s); return s }

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'tincan-store-')); store = open() })
afterEach(() => {
  for (const s of stores.splice(0)) s.close()
  rmSync(dir, { recursive: true, force: true })
})

const record = (over: Partial<GroupRecord> = {}): GroupRecord => ({
  code: { group, creator: 'c'.repeat(43), secret: 'secret', server: 'https://meet.example.com' }, me: 'm'.repeat(43), key: 'PRIVATE-KEY',
  roster: null, autoHost: true, removed: false, clock: 0, ...over
})
const item = (id: string, over: Partial<GroupItem> = {}): GroupItem =>
  ({ id, kind: 'msg', author: 'ada', target: null, at: START, v: 1, body: `{"text":"text of ${id}"}`, sig: `sig-${id}`, ...over })
const react = (target: string, author: string) => item(`r:${target}:${author}`, { kind: 'react', target, author })
const ids = (items: GroupItem[]) => items.map((i) => i.id)
const allFiles = (at: string): string[] =>
  readdirSync(at, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(join(at, e.name)) : [join(at, e.name)]))
const bufferOf = (b: Buffer) => new Uint8Array(b).buffer
async function save(id: string, data: Buffer, order = (n: number[]) => n) {
  await store.startFile(group, { id, size: data.length })
  for (const i of order(Array.from({ length: Math.ceil(data.length / MB) }, (_, n) => n))) {
    await store.writeChunk(group, id, i, bufferOf(data.subarray(i * MB, (i + 1) * MB)))
  }
  return store.finishFile(group, id)
}

test('messages and groups survive closing and opening', async () => {
  await store.save(record())
  await store.save(record({ autoHost: false }))
  await store.put(group, [item('one')], true)
  store.close()
  store = open()
  expect(await store.list()).toEqual([record({ autoHost: false })])
  expect((await store.page(group, 0, 100)).items).toEqual([item('one')])
})

test('nothing readable is on disk', async () => {
  await store.save(record())
  await store.put(group, [item('one', { body: '{"text":"a private message"}' })], true)
  await save(fileId(), Buffer.from('content of a private file'))
  store.close()
  const disk = allFiles(dir).map((f) => readFileSync(f).toString('latin1')).join('')
  for (const text of ['private message', 'PRIVATE-KEY', 'secret', 'meet.example.com', 'private file']) expect(disk).not.toContain(text)
  expect(disk).toContain(group)
})

test('put keeps the newest version in any order, and reports only what changed', async () => {
  const one = item('one'), two = item('one', { v: 2, body: 'two' })
  expect(await store.put(group, [one], true)).toEqual([one])
  expect(await store.put(group, [one], true)).toEqual([])
  expect(await store.put(group, [two], true)).toEqual([two])
  expect(await store.put(group, [one], true)).toEqual([])
  expect(await store.items(group, ['one', 'nope'])).toEqual([two])
  const a = item('tie', { sig: 'a' }), b = item('tie', { sig: 'b' })
  await store.put(group, [b], true)
  expect(await store.put(group, [a], true)).toEqual([])
})

test('unsent messages are kept apart until someone has them', async () => {
  const mine = item('mine')
  await store.put(group, [mine], false)
  expect(await store.unsent(group)).toEqual([mine])
  expect(await store.days(group)).toEqual([])
  const later = { ...mine, at: START + 5, sig: 'a smaller signature' }
  expect(await store.put(group, [later], false)).toEqual([later])
  await store.markSent(group, ['mine'])
  expect(await store.unsent(group)).toEqual([])
  expect(await store.days(group)).toHaveLength(1)
  await store.put(group, [item('echo')], false)
  await store.put(group, [item('echo')], true)
  expect(await store.unsent(group)).toEqual([])
})

test('pages go back through 250 messages without gaps or repeats', async () => {
  const many = Array.from({ length: 250 }, (_, i) => item(`m${String(i).padStart(3, '0')}`, { at: START + i }))
  await store.put(group, [...many, react('m249', 'can'), react('m000', 'can'), item('p:ada', { kind: 'profile' })], true)
  const last = await store.page(group, 0, 100)
  expect(ids(last.items)).toEqual([...ids(many.slice(150)), 'r:m249:can', 'p:ada'])
  const middle = await store.page(group, last.items[0].at, 100)
  expect(ids(middle.items)).toEqual([...ids(many.slice(50, 150)), 'p:ada'])
  const first = await store.page(group, middle.items[0].at, 100)
  expect(ids(first.items)).toEqual([...ids(many.slice(0, 50)), 'r:m000:can', 'p:ada'])
  expect([last.more, middle.more, first.more]).toEqual([true, true, false])
})

test('messages of the same moment stay on one page', async () => {
  await store.put(group, ['a', 'b', 'c', 'd'].map((id, i) => item(id, { at: START + (i > 0 ? 1 : 0) })), true)
  const last = await store.page(group, 0, 2)
  expect(ids(last.items)).toEqual(['b', 'c', 'd'])
  expect(last.more).toBe(true)
  expect(ids((await store.page(group, START + 1, 2)).items)).toEqual(['a'])
})

test('two stores with the same items have the same days, and one edit changes exactly one day', async () => {
  const other = open(join(dir, 'other'))
  const items = Array.from({ length: 30 }, (_, i) => item(`m${i}`, { at: START + (i % 3) * DAY + i }))
  await store.put(group, items, true)
  await other.put(group, items.toReversed(), true)
  const days = await store.days(group)
  expect(days.map(([day]) => day)).toEqual([0, 1, 2].map((n) => START / DAY + n))
  expect(await other.days(group)).toEqual(days)
  await other.put(group, [{ ...items[1], v: 2, sig: 'new' }], true)
  const changed = await other.days(group)
  expect(changed.map(([, hash], i) => hash === days[i][1])).toEqual([true, false, true])
  expect(await other.index(group, days[1][0])).toContainEqual(['m1', 2, 'new'])
  expect(await other.index(group, days[1][0])).toHaveLength(10)
})

test('a file comes back byte for byte, with chunks written in any order', async () => {
  const id = fileId(), data = randomBytes(2.5 * MB)
  const hash = await save(id, data, (n) => n.toReversed())
  expect(hash).toBe(createHash('sha256').update(data).digest('base64url'))
  expect(await store.hasFile(group, id)).toBe(true)
  const back = await Promise.all([0, 1, 2].map((i) => store.readChunk(group, id, i)))
  expect(Buffer.concat(back.map((b) => Buffer.from(b!))).equals(data)).toBe(true)
  expect(await store.readChunk(group, id, 3)).toBeNull()
  expect(await store.readChunk(group, fileId(), 0)).toBeNull()
  await save(fileId(), Buffer.alloc(0))
})

test('a wrong hash or a missing chunk never leaves a file', async () => {
  const id = fileId()
  await store.startFile(group, { id, size: 10 })
  await store.writeChunk(group, id, 0, new ArrayBuffer(10))
  await expect(store.finishFile(group, id, 'x')).rejects.toThrow()
  expect(await store.hasFile(group, id)).toBe(false)
  await store.startFile(group, { id, size: 2 * MB })
  await store.writeChunk(group, id, 1, new ArrayBuffer(MB))
  expect(await store.readChunk(group, id, 0)).toBeNull()
  expect((await store.readChunk(group, id, 1))?.byteLength).toBe(MB)
  await expect(store.finishFile(group, id)).rejects.toThrow()
  expect(allFiles(join(dir, 'group-files'))).toEqual([])
})

test('ids cannot leave their folder, and chunks must fit the announced size', async () => {
  for (const bad of ['../../x', 'a/b', '', 'x'.repeat(23), `${'x'.repeat(21)}.`]) {
    await expect(store.startFile(group, { id: bad, size: 1 })).rejects.toThrow()
    await expect(store.readChunk(bad, fileId(), 0)).rejects.toThrow()
    await expect(store.leave(bad)).rejects.toThrow()
  }
  const id = fileId()
  for (const size of [-1, 1.5, 2 * 1024 ** 3 + 1]) await expect(store.startFile(group, { id, size })).rejects.toThrow()
  await store.startFile(group, { id, size: MB + 5 })
  for (const [index, bytes] of [[0, 5], [1, MB], [2, 5], [-1, MB], [0.5, MB]]) {
    await expect(store.writeChunk(group, id, index, new ArrayBuffer(bytes))).rejects.toThrow()
  }
})

test('the oldest files go first when space runs out, and messages stay', async () => {
  await store.put(group, [item('one')], true)
  await store.setSpace(3 * MB)
  const files = [fileId(), fileId(), fileId(), fileId()]
  for (const id of files) await save(id, randomBytes(MB))
  expect(await Promise.all(files.map((id) => store.hasFile(group, id)))).toEqual([false, true, true, true])
  expect(await store.space()).toEqual({ used: 3 * MB, limit: 3 * MB })
  await store.setSpace(MB)
  expect(await Promise.all(files.map((id) => store.hasFile(group, id)))).toEqual([false, false, false, true])
  await expect(store.startFile(group, { id: fileId(), size: 2 * MB })).rejects.toThrow('no-space')
  expect(await store.hasFile(group, files[3])).toBe(true)
  expect(await store.items(group, ['one'])).toHaveLength(1)
  store.close()
  store = open()
  expect((await store.space()).limit).toBe(MB)
})

test('leaving removes that group only', async () => {
  const other = fileId(), id = fileId()
  await store.save(record())
  await store.save(record({ code: { ...record().code, group: other } }))
  for (const g of [group, other]) await store.put(g, [item('one')], true)
  await save(id, Buffer.from('x'))
  await store.leave(group)
  expect((await store.list()).map((r) => r.code.group)).toEqual([other])
  expect((await store.page(group, 0, 9)).items).toEqual([])
  expect((await store.page(other, 0, 9)).items).toHaveLength(1)
  expect(existsSync(join(dir, 'group-files', group))).toBe(false)
  expect((await store.space()).used).toBe(0)
})

test('half-written files are gone after a restart', async () => {
  const id = fileId()
  await store.startFile(group, { id, size: 2 * MB })
  await store.writeChunk(group, id, 0, new ArrayBuffer(MB))
  store.close()
  store = open()
  expect(allFiles(join(dir, 'group-files'))).toEqual([])
  expect((await store.space()).used).toBe(0)
})

test('with another key the store starts empty and keeps the old one beside it', async () => {
  await store.save(record())
  await save(fileId(), Buffer.from('x'))
  store.close()
  const fresh = open(dir, randomBytes(32))
  expect(await fresh.list()).toEqual([])
  await fresh.save(record())
  fresh.close()
  const kept = readdirSync(dir).filter((name) => name.endsWith('.old'))
  expect(kept.some((name) => name.startsWith('groups.db') && statSync(join(dir, name)).size > 0)).toBe(true)
  expect(kept.some((name) => name.startsWith('group-files'))).toBe(true)
})

test('damaged entries are left out, and a damaged message can come again from the others', async () => {
  const other = randomBytes(16).toString('base64url')
  await store.save(record())
  await store.save(record({ code: { ...record().code, group: other } }))
  await store.put(group, [item('a'), item('b', { at: START + 1 })], true)
  store.close()
  const db = new DatabaseSync(join(dir, 'groups.db'))
  db.prepare('UPDATE items SET body = ? WHERE id = ?').run(randomBytes(60), 'a')
  db.prepare('UPDATE groups SET record = ? WHERE id = ?').run(randomBytes(60), other)
  db.close()

  store = open()
  expect((await store.list()).map((r) => r.code.group)).toEqual([group])
  expect(ids((await store.page(group, 0, 10)).items)).toEqual(['b'])
  expect((await store.index(group, START / DAY)).map(([id]) => id)).toEqual(['b'])
  expect(ids(await store.put(group, [item('a')], true))).toEqual(['a'])
})
