import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { describe as descriptionOf } from '../src/renderer/src/lib/group/link'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A connection that finds its addresses when the test says so. */
function connection() {
  const pc = Object.assign(new EventTarget(), {
    iceGatheringState: 'gathering', localDescription: { sdp: '' },
    setLocalDescription: async () => {},
    found(type: string) {
      pc.localDescription.sdp += `${type} `
      pc.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { type } }))
    }
  })
  return pc
}
const start = (pc: ReturnType<typeof connection>) => {
  const result = { sdp: null as string | null }
  void descriptionOf(pc as unknown as RTCPeerConnection).then((sdp) => { result.sdp = sdp })
  return result
}

test('an adapter without internet does not hold up a connection that knows its public address', async () => {
  const pc = connection(), result = start(pc)
  await vi.advanceTimersByTimeAsync(10)
  pc.found('host')
  await vi.advanceTimersByTimeAsync(500)
  expect(result.sdp).toBe(null)
  pc.found('srflx')
  await vi.advanceTimersByTimeAsync(100)
  pc.found('srflx')
  await vi.advanceTimersByTimeAsync(200)
  expect(result.sdp).toBe('host srflx srflx ')
})

test('without a public address it waits for 2 seconds', async () => {
  const pc = connection(), result = start(pc)
  await vi.advanceTimersByTimeAsync(10)
  pc.found('host')
  await vi.advanceTimersByTimeAsync(1900)
  expect(result.sdp).toBe(null)
  await vi.advanceTimersByTimeAsync(100)
  expect(result.sdp).toBe('host ')
})
