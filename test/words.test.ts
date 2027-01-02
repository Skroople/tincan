import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Typing, matches, nameParts, suggestions } from '../src/renderer/src/lib/words'

const message = (text: string, file?: string) => ({ text, file: file ? { id: 'f', name: file, type: '', size: 1, hash: '' } : undefined })

test('search finds all words, whatever the capitals and accents', () => {
  expect(matches(message('Pizza on Friday at Çiğdem'), 'friday PIZZA')).toBe(true)
  expect(matches(message('Pizza on Friday at Çiğdem'), 'cigdem')).toBe(true)
  expect(matches(message('ISPARTA ılık İzmir'), 'isparta ilik izmir')).toBe(true)
  expect(matches(message('Pizza on Friday'), 'pizza monday')).toBe(false)
  expect(matches(message('', 'Holiday plan.pdf'), 'plan.pdf')).toBe(true)
  expect(matches(message('anything'), '  ')).toBe(false)
})

const named = (text: string, ...names: string[]) => nameParts(text, names).filter((p) => p.name).map((p) => p.text)

test('names are recognised as a whole, the longest first', () => {
  expect(named('@Anna and @Ann!', 'Ann', 'Anna')).toEqual(['@Anna', '@Ann'])
  expect(named('@annabel @Ann', 'Ann')).toEqual(['@Ann'])
  expect(named('hi @ada lovelace, hi @Ada', 'Ada Lovelace')).toEqual(['@ada lovelace'])
  expect(named('me@Anna.com', 'Anna')).toEqual([])
  expect(named('(@Çağrı)', 'Çağrı')).toEqual(['@Çağrı'])
  expect(named('@a.b* @axb*', 'a.b*')).toEqual(['@a.b*'])
  expect(named('@Jean-Luc', 'Jean-Luc')).toEqual(['@Jean-Luc'])
  expect(nameParts('hi @Ann!', ['Ann'])).toEqual([{ text: 'hi ' }, { text: '@Ann', name: 'Ann' }, { text: '!' }])
  expect(nameParts('hi', ['', 'Ann'])).toEqual([{ text: 'hi' }])
})

test('typing @ offers the names that start that way', () => {
  const names = ['Ada Lovelace', 'Can', 'Çağrı']
  expect(suggestions('@', 1, names)).toEqual({ at: 0, names })
  expect(suggestions('hi @c', 5, names)).toEqual({ at: 3, names: ['Can', 'Çağrı'] })
  expect(suggestions('hi @ada lo', 10, names)).toEqual({ at: 3, names: ['Ada Lovelace'] })
  expect(suggestions('hi @can', 4, names)?.names).toEqual(names)
  for (const text of ['hi', 'me@c', '@x', '@can ', 'hi @can there']) expect(suggestions(text, text.length, names)).toBe(null)
})

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

test('typing is told at most every 3 seconds, and again right after a message', () => {
  const send = vi.fn()
  const typing = new Typing(send, () => {})
  for (let i = 0; i < 7; i++) { typing.wrote(); vi.advanceTimersByTime(500) }
  expect(send).toHaveBeenCalledTimes(2)
  typing.sent()
  typing.wrote()
  expect(send).toHaveBeenCalledTimes(3)
})

test('someone is shown as typing until their message or 6 seconds without a sign', () => {
  const shown: string[][] = []
  const typing = new Typing(() => {}, (ids) => shown.push(ids))
  typing.sees('a')
  vi.advanceTimersByTime(4000)
  typing.sees('a')
  typing.sees('b')
  vi.advanceTimersByTime(4000)
  typing.stopped('b')
  typing.stopped('b')
  vi.advanceTimersByTime(2000)
  expect(shown).toEqual([['a'], ['a', 'b'], ['a'], []])
  typing.sees('a')
  typing.close()
  vi.advanceTimersByTime(9000)
  expect(shown.at(-1)).toEqual(['a'])
})
