import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../shared/app'
import type { GroupCode } from '../shared/group'
import { GroupSession } from '../src/renderer/src/lib/group/session'
import { FakeNetwork } from './fake-network'
import { FakeVideo } from './fake-video'
import { PATIENCE, SERVER, person, until, wait, type Person } from './group-people'
import { createGroup, joinGroup } from '../src/renderer/src/lib/group/node'

const { sounds } = vi.hoisted(() => ({ sounds: [] as string[] }))
vi.mock('../src/renderer/src/lib/effects', () => ({ playEffect: (name: string) => { sounds.push(name) }, setEffects: () => {} }))
const notes: string[] = []
const saved = new Map<string, string>()
beforeEach(() => {
  notes.length = sounds.length = 0
  saved.clear()
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) })
  vi.stubGlobal('document', { hasFocus: () => false })
  vi.stubGlobal('Notification', class { constructor(title: string, o: { body: string }) { notes.push(`${title}: ${o.body}`) } })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { tincan: { askAttention: async () => {}, inCall: async () => {}, carrying: async () => {}, video: new FakeVideo(() => true) } }))
})
const open: GroupSession[] = []
afterEach(() => { for (const s of open.splice(0)) s.close() })

/** A session on a PC of the fake network. */
async function session(name: string, net: FakeNetwork, code?: GroupCode, before?: (p: Person) => Promise<unknown>) {
  const p = await person(name, code ? await joinGroup(code) : await createGroup('Friends', SERVER), net)
  p.node.close()
  await wait(5)
  await before?.(p)
  return { p, s: await reopen(name, p) }
}
async function reopen(name: string, p: Person) {
  const s = await GroupSession.open(p.record, { ...DEFAULT_SETTINGS, name, hue: null }, {
    store: p.store, meeting: p.pc.meeting, rtc: p.pc.rtc, now: p.pc.now, patience: PATIENCE
  })
  open.push(s)
  s.subscribe(() => { p.record = s.record })
  return s
}
const texts = (s: GroupSession) => s.state.chat.messages.map((m) => m.text)
async function two() {
  const net = new FakeNetwork()
  const ada = await session('Ada', net)
  await until(() => ada.s.state.phase === 'hosting', 'hosting')
  const can = await session('Can', net, ada.s.record.code)
  await until(() => can.s.state.phase === 'joined' && ada.s.nameOf(can.p.me) === 'Can' && can.s.nameOf(ada.p.me) === 'Ada', 'names')
  return { net, ada, can }
}

test('two people see names, colours, messages, edits and reactions', async () => {
  const { ada, can } = await two()
  expect([ada.s.hueOf(ada.p.me), ada.s.hueOf(can.p.me)]).toEqual([150, 250])
  await ada.s.send('hello')
  await until(() => texts(can.s)[0] === 'hello', 'message')
  await until(() => notes.length === 1, 'notification')
  expect(notes).toEqual(['Friends: Ada sent a message'])
  const [m] = can.s.state.chat.messages
  await can.s.react(m, '👍')
  await ada.s.edit(ada.s.state.chat.messages[0], 'hi')
  await until(() => texts(can.s)[0] === 'hi' && ada.s.state.chat.reactions[m.id]?.[can.p.me]?.[0] === '👍', 'edit and reaction')
  expect(can.s.state.chat.messages[0].edited).toBe(true)
  can.s.applySettings({ ...DEFAULT_SETTINGS, name: 'Canan', hue: 77 })
  await until(() => ada.s.nameOf(can.p.me) === 'Canan' && ada.s.hueOf(can.p.me) === 77, 'new name')
})

test('unread messages count until they are seen, also after a restart', async () => {
  const { ada, can } = await two()
  await ada.s.send('1')
  await ada.s.send('2')
  await until(() => can.s.unread === 2, 'unread')
  expect(ada.s.unread).toBe(0)
  can.s.seen()
  expect(can.s.unread).toBe(0)
  await ada.s.send('3')
  await until(() => can.s.unread === 1, 'unread')
  can.s.close()
  expect((await reopen('Can', can.p)).unread).toBe(1)
})

test('without a host: a new message waits at the end, an edited old one keeps its place', async () => {
  const { ada, can } = await two()
  await can.s.send('old')
  await until(() => texts(ada.s).length === 1, 'old')
  await ada.s.send('newer')
  await until(() => texts(can.s).length === 2 && can.s.state.chat.messages.every((m) => m.state === 'sent'), 'sent')
  ada.s.close()
  await until(() => can.s.state.phase === 'nobody', 'nobody')
  await can.s.edit(can.s.state.chat.messages[0], 'old, edited')
  await can.s.send('later')
  const shown = (s: GroupSession) => s.state.chat.messages.map((m) => [m.text, m.state])
  const expected = [['old, edited', 'sent'], ['newer', 'sent'], ['later', 'waiting']]
  expect(shown(can.s)).toEqual(expected)
  can.s.close()
  const again = await reopen('Can', can.p)
  expect(shown(again)).toEqual(expected)
  await until(() => again.state.phase === 'nobody', 'nobody')
  await again.host()
  await until(() => shown(again)[2][1] === 'sent', 'sent')
})

test('a long history arrives without notifications, opens at the end and goes back without gaps', async () => {
  const net = new FakeNetwork()
  const ada = await session('Ada', net, undefined, async (p) => {
    p.open()
    await until(() => p.state.phase === 'hosting', 'hosting')
    for (let i = 0; i < 700; i++) await p.node.write({ kind: 'msg', body: JSON.stringify({ text: `${i}` }) })
    p.node.close()
    await wait(700) // They were written faster than one per millisecond, so their times are ahead.
  })
  expect(texts(ada.s)).toEqual(Array.from({ length: 100 }, (_, i) => `${600 + i}`))
  await until(() => ada.s.state.phase === 'hosting', 'hosting')
  const can = await session('Can', net, ada.s.record.code)
  await until(async () => (await can.p.texts()).length === 700, 'everything', 10_000)
  expect(can.s.state.chat.messages.length).toBe(300)
  expect(can.s.state.chat.hasOlder).toBe(true)
  for (let i = 0; i < 4; i++) await can.s.older()
  expect(texts(can.s)).toEqual(Array.from({ length: 700 }, (_, i) => `${i}`))
  expect(can.s.state.chat.hasOlder).toBe(false)
  await wait(400)
  expect(notes).toEqual([])
  expect(can.s.unread).toBe(0)
}, 20_000)

test('odd content from a member is shown as unreadable or ignored', async () => {
  const { ada, can } = await two()
  ada.s.close()
  ada.p.open()
  await until(() => ada.p.state.phase === 'hosting' && can.s.state.phase === 'joined', 'hosting')
  for (const body of ['not json', 'null', '5', '{"text":{"a":1}}', '{"text":"ok","file":{"id":"../../x"}}']) await ada.p.node.write({ kind: 'msg', body })
  const ok = await ada.p.node.write({ kind: 'msg', body: '{"text":"fine"}' })
  await ada.p.node.write({ kind: 'react', target: ok.id, body: '[{"a":1},"👍"]' })
  await ada.p.node.write({ kind: 'profile', body: '{"name":{"a":1},"hue":"red;"}' })
  await until(() => texts(can.s).includes('fine') && can.s.state.chat.reactions[ok.id], 'messages')
  expect(can.s.state.chat.messages.map((m) => [m.text, !!m.unreadable, !!m.file])).toEqual([
    ['', true, false], ['', true, false], ['', true, false], ['', true, false], ['ok', false, false], ['fine', false, false]
  ])
  expect(can.s.state.chat.reactions[ok.id][ada.p.me]).toEqual(['👍'])
  expect(can.s.nameOf(ada.p.me)).toBe('Ada')
})

test('a picture is here for both, and a large file tells whose computer has it', async () => {
  const { ada, can } = await two()
  await can.s.sendFile(new File([new Uint8Array(300_000)], 'a.png', { type: 'image/png' }))
  await until(() => ada.s.state.chat.messages[0] && ada.s.fileState(ada.s.state.chat.messages[0]).state === 'here', 'picture')
  await ada.s.sendFile(new File([new Uint8Array(300_000)], 'b.zip'))
  await until(() => can.s.state.chat.messages[1], 'zip')
  const zip = can.s.state.chat.messages[1]
  await until(() => can.s.fileState(zip).state === 'remote', 'remote')
  expect(can.s.fileState(zip).from).toBe('Ada')
  ada.s.close()
  await until(() => can.s.fileState(zip).state === 'away', 'away')
  const huge = { name: 'x', type: '', size: 3 * 1024 ** 3 } as unknown as File
  await can.s.sendFile(huge)
  expect(can.s.state.uploads[0].error).toBe('Files in groups can be up to 2 GB.')
})

test('leaving forgets the group', async () => {
  const { can } = await two()
  await can.s.send('x')
  await can.s.leave()
  await wait(100)
  expect(await can.p.store.list()).toEqual([])
})

test('a call that someone starts rings once and shows who started it', async () => {
  const { ada, can } = await two()
  await until(() => can.s.state.call.possible, 'calls')
  notes.length = sounds.length = 0
  await ada.s.call.join()
  await until(() => can.s.state.call.people.length === 1, 'the call')
  expect(notes).toEqual(['Friends: Ada started a call'])
  // Ada hears that she is in, Can hears the ring.
  expect(sounds).toEqual(['join', 'ring'])
  ada.s.act({ a: 'toggle-mute' })
  await until(() => can.s.state.call.people[0].muted, 'muted')
  ada.s.call.leave()
  await until(() => can.s.state.call.people.length === 0, 'over')
  expect(sounds).toEqual(['join', 'ring', 'mute', 'leave'])
  expect(notes).toHaveLength(1)
})

// ---- replies, deleting, mentions, typing and search ----

test('a reply names its message, also after an edit', async () => {
  const { ada, can } = await two()
  await ada.s.send('pizza?')
  await until(() => texts(can.s).length === 1, 'question')
  await can.s.send('yes', can.s.state.chat.messages[0].id)
  await until(() => texts(ada.s).length === 2, 'answer')
  const answer = () => ada.s.state.chat.messages[1]
  expect(answer().reply).toBe(ada.s.state.chat.messages[0].id)
  await can.s.edit(can.s.state.chat.messages[1], 'yes!')
  await until(() => answer().text === 'yes!', 'edit')
  expect(answer().reply).toBe(ada.s.state.chat.messages[0].id)
})

test('deleting a message takes its text and file away from everyone, also later', async () => {
  const { ada, can } = await two()
  await ada.s.sendFile(new File([new Uint8Array(3000).fill(7)], 'photo.png', { type: 'image/png' }))
  await until(() => can.s.state.chat.messages.length === 1, 'picture')
  const message = can.s.state.chat.messages[0], group = ada.s.id, file = message.file!.id
  await until(() => can.p.store.hasFile(group, file), 'copy')
  can.s.close()
  await ada.s.erase(ada.s.state.chat.messages[0])
  await until(async () => !(await ada.p.store.hasFile(group, file)), 'the file of the author is gone')
  const again = await reopen('Can', can.p)
  await until(() => again.state.chat.messages[0].deleted, 'deleted')
  expect(again.state.chat.messages[0]).toMatchObject({ id: message.id, text: '' })
  expect(again.state.chat.messages[0].file).toBe(undefined)
  await until(async () => !(await can.p.store.hasFile(group, file)), 'the copy is gone')
  expect(JSON.stringify(await can.p.store.items(group, [message.id]))).not.toContain('photo.png')
})

test('deleting a message that names the file of someone else keeps that file', async () => {
  const { ada, can } = await two()
  await ada.s.sendFile(new File([new Uint8Array(3000).fill(7)], 'photo.png', { type: 'image/png' }))
  await until(() => can.s.state.chat.messages.length === 1, 'picture')
  const { file } = can.s.state.chat.messages[0]
  can.p.node = (can.s as unknown as { node: Person['node'] }).node
  const fake = await can.p.node.write({ kind: 'msg', body: JSON.stringify({ text: '', file }) })
  await until(() => ada.s.state.chat.messages.length === 2, 'second')
  await can.p.node.write({ kind: 'msg', body: JSON.stringify({ text: '', deleted: true }), id: fake.id })
  await until(() => ada.s.state.chat.messages[1].deleted, 'deleted')
  await wait(50)
  expect(await ada.p.store.hasFile(ada.s.id, file!.id)).toBe(true)
})

test('the notification says who mentioned you, and nobody else gets it', async () => {
  const { net, ada, can } = await two()
  const deniz = await session('Deniz', net, ada.s.record.code)
  await until(() => can.s.nameOf(deniz.p.me) === 'Deniz' && deniz.s.nameOf(ada.p.me) === 'Ada', 'names')
  await ada.s.send('@can are you there?')
  await until(() => notes.length === 2, 'notifications')
  expect(notes.sort()).toEqual(['Friends: Ada mentioned you', 'Friends: Ada sent a message'])
})

test('everyone sees who is typing, until the message arrives', async () => {
  const { net, ada, can } = await two()
  const deniz = await session('Deniz', net, ada.s.record.code)
  await until(() => deniz.s.state.phase === 'joined' && ada.s.state.online.length === 3, 'three')
  can.s.typing()
  await until(() => deniz.s.state.typing[0] === can.p.me && ada.s.state.typing[0] === can.p.me, 'typing')
  expect(can.s.state.typing).toEqual([])
  await can.s.send('hello')
  await until(() => !deniz.s.state.typing.length && !ada.s.state.typing.length, 'the end')
  ada.s.typing()
  await until(() => deniz.s.state.typing[0] === ada.p.me && can.s.state.typing[0] === ada.p.me, 'the host types')
})

test('a search goes through the whole history without changing what is shown', async () => {
  const net = new FakeNetwork()
  const ada = await session('Ada', net, undefined, async (p) => {
    p.open()
    await until(() => p.state.phase === 'hosting', 'hosting')
    for (let i = 0; i < 1100; i++) await p.node.write({ kind: 'msg', body: JSON.stringify({ text: `${i}` }) })
  })
  const before = ada.s.state.chat, sizes: number[] = []
  let first = ''
  expect(await ada.s.everything((chat) => { sizes.push(chat.messages.length); first = chat.messages[0].text; return true })).toBe(true)
  expect([sizes.at(-1), first]).toEqual([1100, '0'])
  expect(ada.s.state.chat).toBe(before)
  sizes.length = 0
  await ada.s.everything((chat) => { sizes.push(chat.messages.length); return false })
  expect(sizes.length).toBe(1)
})
