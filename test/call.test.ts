import { expect, test } from 'vitest'
import { ringWins, screenLimits, stereoScreenSound } from '../src/renderer/src/lib/call'

test('when both call at once, exactly one call goes through', () => {
  expect([ringWins('a', 'calling'), ringWins('b', 'calling')]).toEqual(['ignore', 'answer'])
  expect(ringWins('a', 'idle')).toBe('ring')
  expect(ringWins('b', 'active')).toBe('ignore')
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
