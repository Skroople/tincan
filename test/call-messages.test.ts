import { expect, test } from 'vitest'
import { assignLines, readCallMessage } from '../src/renderer/src/lib/group/call-messages'

const off = { camera: false, screen: false }

test('people keep their line when others come and go', () => {
  const none = [null, null, null, null, null]
  const three = assignLines(none, ['a', 'b', 'c'])
  expect(three).toEqual(['a', 'b', 'c', null, null])
  expect(assignLines(three, ['a', 'c'])).toEqual(['a', null, 'c', null, null])
  expect(assignLines(['a', null, 'c', null, null], ['c', 'd', 'a'])).toEqual(['a', 'd', 'c', null, null])
})

test('messages with a wrong shape are refused', () => {
  const join = { t: 'call-join', n: 1, sdp: 'v=0', muted: false, deafened: false }
  expect(readCallMessage(join, ['a'])).toEqual({ ...join, ...off })
  for (const bad of [null, 'call', { ...join, n: '1' }, { ...join, sdp: 'x'.repeat(20_001) }, { ...join, muted: 1 }, { t: 'call-x' },
    { t: 'call', people: 'a', lines: [] }, { t: 'call', people: [], lines: [null] }, { t: 'call', people: [null], lines: [null, null, null, null, null] }]) {
    expect(readCallMessage(bad, ['a'])).toBeNull()
  }
})

test('only members count as people in the call', () => {
  const a = { id: 'a', muted: false, deafened: false, camera: true, screen: false }
  expect(readCallMessage({ t: 'call', people: [a, { ...a, id: 'x' }], lines: ['a', 'x', null, null, null] }, ['a', 'b']))
    .toEqual({ t: 'call', people: [a], lines: ['a', null, null, null, null], video: false })
})

test('messages of 0.5.0 mean that there is no video', () => {
  const a = { id: 'a', muted: true, deafened: false }, lines = [null, null, null, null, null]
  expect(readCallMessage({ t: 'call', people: [a], lines }, ['a'])).toEqual({ t: 'call', people: [{ ...a, ...off }], lines, video: false })
  expect(readCallMessage({ t: 'call-state', muted: true, deafened: false, camera: 'yes' }, [])).toEqual({ t: 'call-state', muted: true, deafened: false, ...off })
})

test('a description of video may be longer', () => {
  const join = { t: 'video-join', n: 3, sdp: 'x'.repeat(60_000) }
  expect(readCallMessage(join, [])).toEqual(join)
  expect(readCallMessage({ ...join, t: 'video-joined' }, [])).toEqual({ ...join, t: 'video-joined' })
  expect(readCallMessage({ t: 'video-no', n: 3 }, [])).toEqual({ t: 'video-no', n: 3 })
  expect(readCallMessage({ ...join, sdp: join.sdp + 'x' }, [])).toBeNull()
  expect(readCallMessage({ t: 'video-no' }, [])).toBeNull()
})
