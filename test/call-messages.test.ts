import { expect, test } from 'vitest'
import { assignLines, readCallMessage } from '../src/renderer/src/lib/group/call-messages'

test('people keep their line when others come and go', () => {
  const none = [null, null, null, null, null]
  const three = assignLines(none, ['a', 'b', 'c'])
  expect(three).toEqual(['a', 'b', 'c', null, null])
  expect(assignLines(three, ['a', 'c'])).toEqual(['a', null, 'c', null, null])
  expect(assignLines(['a', null, 'c', null, null], ['c', 'd', 'a'])).toEqual(['a', 'd', 'c', null, null])
})

test('messages with a wrong shape are refused', () => {
  const join = { t: 'call-join', n: 1, sdp: 'v=0', muted: false, deafened: false }
  expect(readCallMessage(join, ['a'])).toEqual(join)
  for (const bad of [null, 'call', { ...join, n: '1' }, { ...join, sdp: 'x'.repeat(20_001) }, { ...join, muted: 1 }, { t: 'call-x' },
    { t: 'call', people: 'a', lines: [] }, { t: 'call', people: [], lines: [null] }, { t: 'call', people: [null], lines: [null, null, null, null, null] }]) {
    expect(readCallMessage(bad, ['a'])).toBeNull()
  }
})

test('only members count as people in the call', () => {
  const a = { id: 'a', muted: false, deafened: false }
  expect(readCallMessage({ t: 'call', people: [a, { ...a, id: 'x' }], lines: ['a', 'x', null, null, null] }, ['a', 'b']))
    .toEqual({ t: 'call', people: [a], lines: ['a', null, null, null, null] })
})
