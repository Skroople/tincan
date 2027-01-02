import { expect, test } from 'vitest'
import {
  addWaiting, applyItems, emptyChat, messageBody, newest, placeHue, reactionList, unreadCount, type Message, type OpenItem
} from '../src/renderer/src/lib/chat'

const msg = (id: string, author: string, at: number): OpenItem =>
  ({ item: { id, kind: 'msg', author, target: null, at, editedAt: null }, value: { text: id } })
const react = (target: string, author: string, list: string[]): OpenItem =>
  ({ item: { id: `r:${target}:${author}`, kind: 'react', author, target, at: 1, editedAt: null }, value: list })

test('reactions of four people count together, and mine is marked', () => {
  const chat = applyItems(emptyChat, [
    msg('m', 'ada', 1), react('m', 'ada', ['👍']), react('m', 'can', ['👍', '🔥']), react('m', 'deniz', ['👍']), react('m', 'ece', ['🔥'])
  ])
  expect(reactionList(chat, 'm', 'can')).toEqual([{ emoji: '👍', mine: true, count: 3 }, { emoji: '🔥', mine: true, count: 2 }])
  expect(reactionList(chat, 'm', 'ece')).toEqual([{ emoji: '🔥', mine: true, count: 2 }, { emoji: '👍', mine: false, count: 3 }])
})

test('messages from six authors sort by time, waiting ones last', () => {
  const waiting: Message = { id: 'w', author: 'ada', at: 2, text: 'w', edited: false, state: 'waiting' }
  const chat = applyItems(addWaiting(emptyChat, waiting), ['f', 'b', 'e', 'a', 'd', 'c'].map((a) => msg(a, a, a.charCodeAt(0))))
  expect(chat.messages.map((m) => m.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'w'])
})

test('six members without a chosen colour get six different ones', () => {
  expect([0, 1, 2, 3, 4, 5].map(placeHue)).toEqual([150, 250, 30, 330, 90, 200])
  expect(Number.isFinite(placeHue(-1))).toBe(true)
})

test('unread counts only what others wrote after the last look', () => {
  const chat = applyItems(emptyChat, [msg('1', 'ada', 10), msg('2', 'can', 20), msg('3', 'can', 30), msg('4', 'me', 40)])
  expect([unreadCount(chat, 'me', 0), unreadCount(chat, 'me', 20), unreadCount(chat, 'me', 30)]).toEqual([3, 1, 0])
})

test('a long history shows its newest part, without gaps', () => {
  const all = Array.from({ length: 500 }, (_, i) => msg(`m${i}`, 'ada', i))
  let chat = emptyChat
  for (const from of [300, 200, 100, 0, 400]) chat = newest(applyItems(chat, all.slice(from, from + 100)), 300)
  expect(chat.hasOlder).toBe(true)
  expect(chat.messages.map((m) => m.at)).toEqual(Array.from({ length: 300 }, (_, i) => 200 + i))
})

test('a deleted message stays in its place for going back, but does not count as unread', () => {
  const gone: OpenItem = { item: { ...msg('2', 'can', 20).item, editedAt: 25 }, value: { text: '', deleted: true } }
  const chat = applyItems(applyItems(emptyChat, [msg('1', 'can', 10), msg('2', 'can', 20)]), [gone])
  expect(chat.messages.map((m) => [m.id, !!m.deleted])).toEqual([['1', false], ['2', true]])
  expect(unreadCount(chat, 'me', 0)).toBe(1)
})

test('a message has only what belongs there', () => {
  expect(messageBody({ text: 'hi', reply: 'abc', other: 1 })).toEqual({ text: 'hi', reply: 'abc' })
  expect(messageBody({ text: 'hi', reply: 5 })).toEqual({ text: 'hi' })
  expect(messageBody({ text: 'hi', reply: 'x'.repeat(200) })).toEqual({ text: 'hi' })
  expect(messageBody({ text: 'secret', deleted: true, reply: 'abc' })).toEqual({ text: '', deleted: true })
  for (const wrong of [null, 'hi', { text: 5 }, {}]) expect(messageBody(wrong)).toBe(null)
})
