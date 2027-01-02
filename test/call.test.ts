import { expect, test } from 'vitest'
import { ringWins, screenLimits, stereoScreenSound } from '../src/renderer/src/lib/call'
import { SCREEN_HEIGHTS } from '../shared/app'

test('when both call at once, exactly one call goes through', () => {
  expect([ringWins('a', 'calling'), ringWins('b', 'calling')]).toEqual(['ignore', 'answer'])
  expect(ringWins('a', 'idle')).toBe('ring')
  expect(ringWins('b', 'active')).toBe('ignore')
})

test('every screen quality has its own limits at 30 and 60 fps', () => {
  const mbps = SCREEN_HEIGHTS.map((height) => [30, 60].map((fps) => {
    const { scale, maxBitrate, maxFramerate } = screenLimits({ height, fps: fps as 30 | 60, sound: true }, false)
    expect([scale, maxFramerate]).toEqual([1, fps])
    return maxBitrate / 1e6
  }))
  expect(SCREEN_HEIGHTS).toEqual([480, 720, 1080, 1440, 2160])
  expect(mbps).toEqual([[1.5, 2.5], [4, 6], [8, 12], [14, 20], [25, 40]])
})

test('relaying leaves small pictures as they are and scales 1440p down', () => {
  expect(screenLimits({ height: 720, fps: 60, sound: true }, true)).toEqual({ scale: 1, maxBitrate: 6e6, maxFramerate: 60 })
  expect(screenLimits({ height: 1440, fps: 30, sound: true }, true)).toEqual({ scale: 1440 / 1080, maxBitrate: 8e6, maxFramerate: 30 })
})

test('relayed screen sharing is capped at 1080p', () => {
  expect(screenLimits({ height: 2160, fps: 60, sound: true }, false)).toEqual({ scale: 1, maxBitrate: 40e6, maxFramerate: 60 })
  expect(screenLimits({ height: 2160, fps: 60, sound: true }, true)).toEqual({ scale: 2, maxBitrate: 12e6, maxFramerate: 60 })
  expect(screenLimits({ height: 1080, fps: 30, sound: true }, true)).toEqual({ scale: 1, maxBitrate: 8e6, maxFramerate: 30 })
})

test('only the shared sound line becomes stereo, once', () => {
  const audio = 'm=audio 9\r\na=fmtp:111 minptime=10;useinbandfec=1\r\n'
  const sdp = `v=0\r\n${audio}m=video 9\r\nm=video 9\r\n${audio}m=application 9\r\n`
  const out = stereoScreenSound(stereoScreenSound(sdp))
  expect(out.match(/sprop-stereo=1/g)).toHaveLength(1)
  expect(out.lastIndexOf('m=audio')).toBeLessThan(out.indexOf('sprop-stereo'))
})
