import { randomBytes } from 'node:crypto'
import { expect, test } from 'vitest'
import { MAX_GROUP_FILE_BYTES, type GroupFile, type GroupItem } from '../shared/group'
import { randomId } from '../src/renderer/src/lib/crypto'
import { GroupFiles, type FileProgress } from '../src/renderer/src/lib/group/files'
import { FakeNetwork } from './fake-network'
import { group, phase, until, wait, type Person } from './group-people'

const MB = 1024 * 1024
const png = (size: number, name = 'a.png') => new File([randomBytes(size)], name, { type: 'image/png' })
const zip = (size: number) => new File([randomBytes(size)], 'big.zip', { type: 'application/zip' })

/** What GroupSession does with files: shows their state, and loads what should be here. */
class Files {
  state = new Map<string, FileProgress>()
  files: GroupFiles
  constructor(readonly p: Person) {
    this.files = this.open()
  }
  open() {
    this.files = new GroupFiles(this.p.node, this.p.store, this.p.record.code.group, (id, s) => this.state.set(id, s), { pause: 30, silence: 1500 })
    const show = this.p.shown.set.bind(this.p.shown)
    this.p.shown.set = (id: string, item: GroupItem & { sent: boolean }) => {
      const { file } = JSON.parse(item.body) as { file?: GroupFile }
      if (file) void this.files.seen(item, file, true)
      return show(id, item)
    }
    return this.files
  }
  async send(file: File) {
    const saved = await this.files.add(file, () => {})
    const item = await this.p.node.write({ kind: 'msg', body: JSON.stringify({ file: saved }) })
    return { item, file: saved }
  }
  here = (f: GroupFile) => this.p.store.hasFile(this.p.record.code.group, f.id)
  async same(f: GroupFile, original: File) {
    return Buffer.from(await (await this.files.open(f)).arrayBuffer()).equals(Buffer.from(await original.arrayBuffer()))
  }
}
async function setup(names = ['Ada', 'Can', 'Deniz'], rate = Infinity) {
  const net = new FakeNetwork()
  net.rate = rate
  const all = (await group(net, names)).map((p) => new Files(p))
  return { net, all }
}

test('a picture of 3 MB reaches all five others without asking', async () => {
  const { all } = await setup(['Ada', 'Can', 'Deniz', 'Ece', 'Filiz', 'Gül'])
  const original = png(3 * MB - 7)
  const { file } = await all[2].send(original)
  await until(async () => (await Promise.all(all.map((f) => f.here(file)))).every(Boolean), 'picture everywhere', 8000)
  for (const f of all) expect(await f.same(file, original)).toBe(true)
  expect(all[4].state.get(file.id)).toEqual({ state: 'here', done: file.size })
}, 12_000)

test('a zip and a picture of 11 MB reach only the host, and others when they ask', async () => {
  const { all: [ada, can, deniz] } = await setup()
  const one = zip(2 * MB + 5), two = png(11 * MB)
  const a = await can.send(one), b = await can.send(two)
  await until(async () => await ada.here(a.file) && ada.here(b.file), 'host has both', 8000)
  await wait(100)
  expect([await deniz.here(a.file), await deniz.here(b.file)]).toEqual([false, false])
  expect(deniz.state.get(a.file.id)?.state).toBe('remote')
  await deniz.files.load(a.item, a.file)
  expect(await deniz.same(a.file, one)).toBe(true)
}, 12_000)

test('a file is there after the sender left, through the host', async () => {
  const { all: [ada, can, deniz] } = await setup()
  const { item, file } = await can.send(zip(MB))
  await until(() => ada.here(file), 'host has it')
  can.p.node.close()
  await deniz.files.load(item, file)
  expect(await deniz.here(file)).toBe(true)
})

test('a file is there after the host changed, while the sender is online', async () => {
  const { all: [ada, can, deniz, ece] } = await setup(['Ada', 'Can', 'Deniz', 'Ece'])
  const original = zip(3 * MB)
  const { item, file } = await can.send(original)
  await until(() => ada.here(file), 'host has it')
  ada.p.node.close()
  await phase(deniz.p, 'nobody')
  expect(ece.state.get(file.id)?.state).toBe('away')
  await deniz.p.node.host()
  await phase(ece.p, 'joined')
  await phase(can.p, 'joined')
  await ece.files.load(item, file)
  expect(await ece.same(file, original)).toBe(true)
})

test('two people ask while the host is still loading: it loads once, and both get it', async () => {
  const { net, all: [ada, can, deniz, ece] } = await setup(['Ada', 'Can', 'Deniz', 'Ece'], 4000)
  const original = zip(4 * MB)
  const { item, file } = await can.send(original)
  await until(() => deniz.p.shown.has(item.id) && ece.p.shown.has(item.id), 'message')
  net.pieces = 0
  await Promise.all([deniz.files.load(item, file), ece.files.load(item, file)])
  expect(await ada.same(file, original)).toBe(true)
  expect(await ece.same(file, original)).toBe(true)
  expect(net.pieces).toBeLessThanOrEqual(3 * 64)
}, 15_000)

test('the sender quits halfway: nothing opens, and it goes on when they are back', async () => {
  const { all: [ada, can, deniz] } = await setup(['Ada', 'Can', 'Deniz'], 1000)
  const original = zip(4 * MB)
  const { item, file } = await can.send(original)
  await until(() => (ada.state.get(file.id)?.done ?? 0) >= MB, 'some of it', 8000)
  const asking = deniz.files.load(item, file)
  asking.catch(() => {})
  can.p.node.close()
  await expect(asking).rejects.toThrow('away')
  expect(ada.state.get(file.id)?.state).toBe('away')
  expect(await ada.here(file)).toBe(false)
  await expect(deniz.files.open(file)).rejects.toThrow()
  await expect(deniz.files.load(item, file)).rejects.toThrow('away')
  can.p.open()
  can.open()
  await until(() => ada.here(file), 'host has it', 10_000)
  await until(() => deniz.here(file), 'Deniz gets it without asking again', 10_000)
  expect(await deniz.same(file, original)).toBe(true)
}, 30_000)

test('changed content is refused and deleted', async () => {
  const { all: [ada, can] } = await setup(['Ada', 'Can'])
  const saved = await can.files.add(zip(MB), () => {})
  const wrong = { ...saved, hash: 'x'.repeat(43) }
  await can.p.node.write({ kind: 'msg', body: JSON.stringify({ file: wrong }) })
  await until(() => ada.state.get(saved.id)?.state === 'failed', 'failed')
  expect(await ada.here(saved)).toBe(false)
})

test('a picture that is deleted while it loads stops loading and leaves nothing behind', async () => {
  const { net, all: [ada, can, deniz] } = await setup(undefined, 4000)
  const { item, file } = await can.send(png(6 * MB))
  await until(() => ada.state.get(file.id)?.state === 'loading' && ada.state.get(file.id)!.done > 0 && deniz.state.get(file.id)?.state === 'loading', 'both are loading')
  await can.p.node.write({ id: item.id, kind: 'msg', body: JSON.stringify({ text: '', deleted: true }) })
  await until(() => [ada, deniz].every((f) => f.state.get(file.id)?.state === 'failed'), 'both stopped')
  net.rate = Infinity
  await wait(300)
  for (const f of [ada, can, deniz]) expect(await f.here(file)).toBe(false)
  // The next one is not held up by it.
  const next = await can.send(png(MB))
  await until(async () => await ada.here(next.file) && deniz.here(next.file), 'the next picture')
}, 10_000)

test('a file over 2 GB is refused before reading it', async () => {
  const { all: [ada] } = await setup(['Ada', 'Can'])
  const huge = { name: 'x', type: '', size: MAX_GROUP_FILE_BYTES + 1, slice() { throw new Error('read') } } as unknown as File
  await expect(ada.files.add(huge, () => {})).rejects.toThrow('too-big')
})

test('only files of messages are given out', async () => {
  const { all: [ada, can] } = await setup(['Ada', 'Can'])
  const secret = await ada.files.add(zip(1000), () => {})
  const { item } = await ada.send(zip(500))
  await until(() => can.p.shown.has(item.id), 'message')
  const fake = { ...item }
  await expect(can.files.load(fake, secret)).rejects.toThrow('away')
  await expect(can.files.load({ ...item, id: randomId() }, secret)).rejects.toThrow('away')
  expect(await can.here(secret)).toBe(false)
  // Nonsense does not stop anything.
  const link = can.p.node.links.get(ada.p.me)!
  for (const junk of [{ t: 'chunk-get' }, { t: 'chunk-get', n: 'x', item: 5, file: null, i: -1 }, { t: 'chunk-none', n: 99 }]) await link.send(junk as never)
  await link.sendPiece(new ArrayBuffer(3))
  await link.sendPiece(new ArrayBuffer(20))
  const ok = await ada.send(png(1000))
  await until(() => can.here(ok.file), 'picture')
})

test('a small picture arrives while a large file is moving', async () => {
  // 2 MB a second.
  const { all: [ada, can] } = await setup(['Ada', 'Can'], 2000)
  const big = await can.send(zip(12 * MB))
  await until(() => (ada.state.get(big.file.id)?.done ?? 0) > 0, 'moving', 5000)
  const t = Date.now()
  const small = await can.send(png(100_000))
  await until(() => ada.here(small.file), 'picture')
  expect(Date.now() - t).toBeLessThan(2000)
  expect(await ada.here(big.file)).toBe(false)
}, 15_000)
