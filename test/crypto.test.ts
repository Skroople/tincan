import { expect, test } from 'vitest'
import { addWaiting, applyItems, emptyChat, openItems, reactionList, toggled, type Message } from '../src/renderer/src/lib/chat'
import {
  decodeInvite, decryptJson, deriveKeys, encodeInvite, encryptJson, itemContext, newInvite, serverAddress
} from '../src/renderer/src/lib/crypto'
import { initialVoice, isMuted, micOpen, voice, type VoiceAction } from '../src/renderer/src/lib/voice-state'
import type { Item, ItemKind, MemberId } from '../shared/protocol'

test('invite code survives a round trip, also with line breaks from a chat app', async () => {
  const invite = newInvite('https://tincan.example.workers.dev')
  const code = await encodeInvite(invite)
  expect(await decodeInvite(`  ${code.slice(0, 40)}\n${code.slice(40)} `)).toEqual(invite)
})

test('damaged or foreign invite codes are refused', async () => {
  const code = await encodeInvite(newInvite('https://tincan.example.workers.dev'))
  const swapped = code.slice(0, 20) + (code[20] === 'A' ? 'B' : 'A') + code.slice(21)
  for (const bad of ['', 'hello', code.slice(0, -3), swapped, 'tincan1.', 'tincan1.%%%']) {
    expect(await decodeInvite(bad), bad).toBeNull()
  }
  expect(await decodeInvite(await encodeInvite({ ...newInvite(''), server: 'http://evil.example' }))).toBeNull()
})

test('server address needs https except on this computer', () => {
  expect(serverAddress('tincan.me.workers.dev/')).toBe('https://tincan.me.workers.dev')
  expect(serverAddress('http://localhost:8787')).toBe('http://localhost:8787')
  expect(serverAddress('http://example.com')).toBeNull()
  expect(serverAddress('')).toBeNull()
})

const keys = await deriveKeys(newInvite('').secret)
const make = async (id: string, kind: ItemKind, author: MemberId, value: unknown, extra: Partial<Item> = {}): Promise<Item> => ({
  id, kind, author, target: null, at: 1, editedAt: null, seq: 1,
  body: await encryptJson(keys.contentKey, value, itemContext({ id, kind, author })), ...extra
})

test('same secret gives the same keys, and the token is not the secret', async () => {
  const secret = newInvite('').secret
  const [one, two] = [await deriveKeys(secret), await deriveKeys(secret)]
  expect(one.roomToken).toBe(two.roomToken)
  expect(one.roomToken).not.toBe(secret)
  const body = await encryptJson(one.contentKey, 'ş ğ ı 🎉', 'x')
  expect(await decryptJson(two.contentKey, body, 'x')).toBe('ş ğ ı 🎉')
  await expect(decryptJson(keys.contentKey, body, 'x')).rejects.toBeTruthy()
})

test('a server that changes text, author or place is caught', async () => {
  const item = await make('message-1', 'msg', 'a', { text: 'hi' })
  const flipped = item.body.slice(0, 30) + (item.body[30] === 'A' ? 'B' : 'A') + item.body.slice(31)
  const opened = await openItems(keys.contentKey, [
    item, { ...item, body: flipped }, { ...item, author: 'b' }, { ...item, id: 'message-2' }, { ...item, kind: 'react' }
  ])
  expect(opened.map((o) => o.value)).toEqual([{ text: 'hi' }, null, null, null, null])
  expect(applyItems(emptyChat, [opened[1]]).messages[0]).toMatchObject({ unreadable: true, text: '' })
})

test('edits replace text in place and reactions merge per person', async () => {
  const open = (items: Item[]) => openItems(keys.contentKey, items)
  let chat = applyItems(emptyChat, await open([
    await make('message-2', 'msg', 'b', { text: 'second' }, { at: 20 }),
    await make('message-1', 'msg', 'a', { text: 'first' }, { at: 10 })
  ]), { history: true })
  const waiting: Message = { id: 'message-3', author: 'a', at: 5, text: 'later', edited: false, state: 'waiting' }
  chat = addWaiting(chat, waiting)
  expect(chat.messages.map((m) => m.text)).toEqual(['first', 'second', 'later'])

  chat = applyItems(chat, await open([
    await make('message-1', 'msg', 'a', { text: 'changed' }, { at: 10, editedAt: 30 }),
    await make('message-3', 'msg', 'a', { text: 'later' }, { at: 40 }),
    await make('r:message-1:a', 'react', 'a', ['👍', '❤️'], { target: 'message-1' }),
    await make('r:message-1:b', 'react', 'b', ['👍'], { target: 'message-1' })
  ]))
  expect(chat.messages.map((m) => [m.text, m.edited, m.state])).toEqual([
    ['changed', true, 'sent'], ['second', false, 'sent'], ['later', false, 'sent']
  ])
  expect(reactionList(chat, 'message-1', 'b')).toEqual([
    { emoji: '👍', mine: true, count: 2 }, { emoji: '❤️', mine: false, count: 1 }
  ])
  expect(toggled(['👍'], '👍')).toEqual([])
})

test('an edit to a message that is not loaded does not appear out of place', async () => {
  const open = (items: Item[]) => openItems(keys.contentKey, items)
  let chat = applyItems(emptyChat, await open([await make('message-9', 'msg', 'a', { text: 'new' }, { at: 90 })]), { history: true, more: true })
  chat = applyItems(chat, await open([await make('message-1', 'msg', 'a', { text: 'old edit' }, { at: 1, editedAt: 99 })]))
  expect(chat.messages.map((m) => m.id)).toEqual(['message-9'])
})

const after = (...actions: VoiceAction[]) => actions.reduce(voice, initialVoice)

test('undeafening brings back the earlier mute choice', () => {
  const deafen: VoiceAction = { a: 'toggle-deafen' }, mute: VoiceAction = { a: 'toggle-mute' }
  expect(isMuted(after(deafen))).toBe(true)
  expect(isMuted(after(deafen, deafen))).toBe(false)
  expect(isMuted(after(mute, deafen, deafen))).toBe(true)
  expect(after(deafen, mute)).toMatchObject({ muted: false, deafened: false })
})

test('push-to-talk opens the mic only while held, and never through mute', () => {
  const ptt: VoiceAction = { a: 'push-to-talk', on: true }, down: VoiceAction = { a: 'hold', down: true }
  expect(micOpen(after(ptt))).toBe(false)
  expect(micOpen(after(ptt, down))).toBe(true)
  expect(micOpen(after(ptt, down, { a: 'hold', down: false }))).toBe(false)
  expect(micOpen(after(ptt, { a: 'toggle-mute' }, down))).toBe(false)
  expect(micOpen(after(ptt, down, { a: 'push-to-talk', on: true }))).toBe(false)
})

test('a profile carries a colour, and older versions without one still work', async () => {
  const open = (items: Item[]) => openItems(keys.contentKey, items)
  const chat = applyItems(emptyChat, await open([
    await make('p:a', 'profile', 'a', { name: 'Ada', hue: 150 }), await make('p:b', 'profile', 'b', { name: 'Deniz' })
  ]))
  expect(chat.names).toEqual({ a: 'Ada', b: 'Deniz' })
  expect(chat.hues).toEqual({ a: 150 })
  const odd = applyItems(chat, await open([await make('p:a', 'profile', 'a', { name: 'Ada', hue: 'red;' })]))
  expect(odd.hues).toEqual({ a: 150 })
})
