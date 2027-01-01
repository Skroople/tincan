import { expect, test } from 'vitest'
import { MAX_ITEM_CHARS, type GroupCode, type GroupItem, type Roster } from '../shared/group'
import { decodeInvite, encodeInvite, newInvite, randomId } from '../src/renderer/src/lib/crypto'
import {
  decodeCode, encodeGroupCode, newItemId, newMember, newer, signItem, signRoster, validItem, validRoster
} from '../src/renderer/src/lib/group/identity'

const NOW = Date.UTC(2027, 0, 1)
const [ada, can, eve] = await Promise.all([newMember(), newMember(), newMember()])
const code: GroupCode = { group: randomId(), creator: ada.me, secret: randomId(), server: 'https://meet.example.com' }
const list = (over: Partial<Roster> = {}) =>
  ({ group: code.group, v: 1, name: 'Friends', creator: ada.me, members: [ada.me, can.me], removed: [], ...over })
const roster = await signRoster(ada.key, list())
const message = (over: Partial<GroupItem> = {}) =>
  ({ id: newItemId(can.me), kind: 'msg' as const, author: can.me, target: null, at: NOW, v: 1, body: '{"text":"hi"}', ...over })
const valid = (item: unknown, r = roster) => validItem(code.group, r, item, NOW)

test('a group code survives a round trip, with spaces and line breaks added', async () => {
  const text = await encodeGroupCode(code)
  expect(text).toMatch(/^tincan2\./)
  expect(await decodeCode(`  ${text.slice(0, 20)}\n ${text.slice(20)} `)).toEqual({ kind: 'group', code })
})

test('a damaged group code is refused', async () => {
  const text = await encodeGroupCode(code)
  for (const at of [10, 40, 80, text.length - 2]) {
    expect(await decodeCode(text.slice(0, at) + (text[at] === 'A' ? 'B' : 'A') + text.slice(at + 1))).toBeNull()
  }
  for (const other of ['', 'hello', 'tincan2.', text.slice(0, -10), text.replace('tincan2', 'tincan3')]) {
    expect(await decodeCode(other)).toBeNull()
  }
})

test('a two-person code still opens as one, and 0.3.0 refuses a group code', async () => {
  const invite = newInvite('https://x.workers.dev')
  expect(await decodeCode(await encodeInvite(invite))).toEqual({ kind: 'two', invite })
  expect(await decodeInvite(await encodeGroupCode(code))).toBeNull()
})

test('a signed item is valid, and no field can be changed', async () => {
  const item = await signItem(can.key, code.group, message())
  expect(await valid(item)).toBe(true)
  const other: Partial<GroupItem>[] = [
    { id: newItemId(can.me) }, { kind: 'profile', id: `p:${can.me}` }, { at: NOW - 1 }, { v: 2 }, { body: '{}' }, { sig: roster.sig }
  ]
  for (const change of other) expect(await valid({ ...item, ...change }), JSON.stringify(change)).toBe(false)
})

test('a signature from one group does not count in another', async () => {
  const item = await signItem(can.key, code.group, message())
  expect(await validItem(randomId(), { ...roster }, item, NOW)).toBe(false)
})

test('items from strangers are refused, from removed members accepted', async () => {
  const item = await signItem(eve.key, code.group, message({ author: eve.me, id: newItemId(eve.me) }))
  expect(await valid(item)).toBe(false)
  expect(await valid(item, await signRoster(ada.key, list({ removed: [eve.me] })))).toBe(true)
})

test('an id must belong to its author', async () => {
  expect(await valid(await signItem(can.key, code.group, message({ id: newItemId(ada.me) })))).toBe(false)
  expect(await valid(await signItem(can.key, code.group, message({ id: 'x' })))).toBe(false)
  expect(await valid(await signItem(can.key, code.group, message({ kind: 'profile', id: `p:${ada.me}` })))).toBe(false)
  expect(await valid(await signItem(can.key, code.group, message({ kind: 'profile', id: `p:${can.me}` })))).toBe(true)
})

test("a reaction must be one member's own", async () => {
  const target = newItemId(ada.me)
  const react = (over: Partial<GroupItem>) => signItem(can.key, code.group, message({ kind: 'react', target, id: `r:${target}:${can.me}`, ...over }))
  expect(await valid(await react({}))).toBe(true)
  expect(await valid(await react({ id: `r:${target}:${ada.me}` }))).toBe(false)
  expect(await valid(await react({ target: null }))).toBe(false)
  expect(await valid(await react({ target: 'x', id: `r:x:${can.me}` }))).toBe(false)
})

test('too long, malformed, or more than an hour in the future, is refused', async () => {
  const signed = (over: Partial<GroupItem>) => signItem(can.key, code.group, message(over))
  expect(await valid(await signed({ at: NOW + 3_600_000 }))).toBe(true)
  expect(await valid(await signed({ at: NOW + 3_600_001 }))).toBe(false)
  expect(await valid(await signed({ body: 'x'.repeat(MAX_ITEM_CHARS) }))).toBe(true)
  expect(await valid(await signed({ body: 'x'.repeat(MAX_ITEM_CHARS + 1) }))).toBe(false)
  for (const v of [0, 1.5, -1, '1' as never]) expect(await valid(await signed({ v }))).toBe(false)
  for (const junk of [null, 1, 'x', [], {}, { ...message(), sig: 5 }, { ...message(), sig: '!' }]) expect(await valid(junk)).toBe(false)
})

test('only the creator can sign the member list', async () => {
  expect(await validRoster(code, roster)).toBe(true)
  expect(await validRoster(code, await signRoster(can.key, list({ v: 2 })))).toBe(false)
  expect(await validRoster(code, await signRoster(can.key, list({ creator: can.me })))).toBe(false)
  expect(await validRoster(code, { ...roster, members: [...roster.members, eve.me] })).toBe(false)
  expect(await validRoster({ ...code, group: randomId() }, roster)).toBe(false)
})

test('a list with 7 members, a duplicate, or without the creator is refused', async () => {
  const ids = await Promise.all(Array.from({ length: 5 }, async () => (await newMember()).me))
  const check = async (over: Partial<Roster>) => validRoster(code, await signRoster(ada.key, list(over)))
  expect(await check({ members: [ada.me, ...ids] })).toBe(true)
  expect(await check({ members: [ada.me, can.me, ...ids] })).toBe(false)
  expect(await check({ members: [ada.me, can.me, can.me] })).toBe(false)
  expect(await check({ members: [can.me] })).toBe(false)
  expect(await check({ members: [ada.me, 'x'] })).toBe(false)
  expect(await check({ removed: [can.me] })).toBe(false)
  expect(await check({ name: '' })).toBe(false)
  expect(await check({ name: 'x'.repeat(41) })).toBe(false)
  for (const junk of [null, {}, [], 'x']) expect(await validRoster(code, junk)).toBe(false)
})

test('the higher version wins, and a tie is the same everywhere', async () => {
  const id = newItemId(can.me)
  const [one, two, tie] = await Promise.all([
    signItem(can.key, code.group, message({ id })), signItem(can.key, code.group, message({ id, v: 2, body: 'a' })),
    signItem(can.key, code.group, message({ id, v: 2, body: 'b' }))
  ])
  expect(newer(one, undefined)).toBe(true)
  expect(newer(two, one)).toBe(true)
  expect(newer(one, two)).toBe(false)
  expect(newer(two, two)).toBe(false)
  expect(newer(two, tie)).toBe(!newer(tie, two))
})
