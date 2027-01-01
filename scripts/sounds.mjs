// Makes every sound effect from two ingredients: a plucked string and a tap on a tin can.
// Run with `npm run sounds`. Another output folder can be given for comparing.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const RATE = 48000
const [out = 'src/renderer/src/sounds'] = process.argv.slice(2)

let seed = 7
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
const midi = (note) => 440 * 2 ** ((note - 69) / 12)

/** Karplus-Strong string: a burst of noise circling a delay line that softens it on every pass. */
function pluck(mix, at, note, { gain = 0.5, seconds = 0.9, damping = 0.5 } = {}) {
  const period = RATE / midi(note) - 0.5
  const size = Math.floor(period)
  const fraction = period - size
  const line = Float64Array.from({ length: size + 1 }, noise)
  for (let i = 1; i < line.length; i++) line[i] = 0.5 * line[i] + 0.5 * line[i - 1]
  const loss = 0.001 ** (1 / (midi(note) * seconds))
  let pos = 0
  let last = 0
  const start = Math.round(at * RATE)
  for (let i = 0; i < seconds * 1.3 * RATE && start + i < mix.length; i++) {
    const next = (pos + 1) % line.length
    const value = line[pos] * (1 - fraction) + line[next] * fraction
    line[pos] = loss * ((1 - damping) * value + damping * last)
    last = value
    mix[start + i] += value * gain
    pos = next
  }
}

/** A tin can rings at a few unrelated pitches that die out quickly. */
function tap(mix, at, { gain = 0.25, pitch = 1, seconds = 0.09 } = {}) {
  const start = Math.round(at * RATE)
  const modes = [[820, 1], [1370, 0.6], [2240, 0.45], [3310, 0.22]]
  for (let i = 0; i < seconds * 6 * RATE && start + i < mix.length; i++) {
    const t = i / RATE
    let value = noise() * 0.5 * Math.exp(-t / 0.002)
    for (const [hz, level] of modes) {
      value += level * Math.sin(2 * Math.PI * hz * pitch * t) * Math.exp((-t / seconds) * (1 + hz / 2500))
    }
    mix[start + i] += value * gain * Math.min(1, i / 24)
  }
}

const BRIGHT = { damping: 0.3 }

// Notes come from one D major pentatonic scale. Up means on, down means off.
const sounds = {
  ring: [2.6, (m) => {
    for (const at of [0, 0.9]) {
      tap(m, at, { gain: 0.12 })
      ;[62, 69, 74].forEach((n, i) => pluck(m, at + i * 0.13, n, { gain: 0.5, seconds: 1.3 }))
    }
  }],
  calling: [2.6, (m) => { pluck(m, 0, 62, { gain: 0.35 }); pluck(m, 0.32, 62, { gain: 0.22 }) }],
  join: [1, (m) => { pluck(m, 0, 62, BRIGHT); pluck(m, 0.09, 69, BRIGHT); tap(m, 0.18, { gain: 0.1, pitch: 1.2 }) }],
  leave: [1, (m) => { pluck(m, 0, 69); pluck(m, 0.1, 62, { seconds: 0.7 }) }],
  // Mute is a stopped low string. Unmute rings open and higher, so each is clear on its own.
  mute: [0.3, (m) => { tap(m, 0, { gain: 0.16, pitch: 0.55, seconds: 0.02 }); pluck(m, 0, 50, { seconds: 0.12 }) }],
  unmute: [0.5, (m) => { tap(m, 0, { gain: 0.1, pitch: 1.2, seconds: 0.05 }); pluck(m, 0.02, 74, { ...BRIGHT, seconds: 0.4 }) }],
  deafen: [0.45, (m) => { pluck(m, 0, 57, { seconds: 0.14 }); pluck(m, 0.1, 50, { seconds: 0.14 }); tap(m, 0.1, { gain: 0.14, pitch: 0.5, seconds: 0.03 }) }],
  undeafen: [0.7, (m) => { pluck(m, 0, 69, { ...BRIGHT, seconds: 0.3 }); pluck(m, 0.1, 76, { ...BRIGHT, seconds: 0.5 }) }],
  message: [0.7, (m) => { tap(m, 0, { gain: 0.12, pitch: 1.1, seconds: 0.04 }); pluck(m, 0, 74, { ...BRIGHT, seconds: 0.35 }); pluck(m, 0.08, 78, { ...BRIGHT, seconds: 0.5 }) }],
  'share-start': [0.9, (m) => { [66, 69, 74].forEach((n, i) => pluck(m, i * 0.07, n, { ...BRIGHT, gain: 0.42, seconds: 0.7 })) }],
  'share-stop': [0.9, (m) => { [74, 69, 66].forEach((n, i) => pluck(m, i * 0.07, n, { ...BRIGHT, gain: 0.42, seconds: 0.6 })) }]
}
const PEAK = { ring: 0.7, calling: 0.35, mute: 0.4, unmute: 0.4, deafen: 0.45, undeafen: 0.45, message: 0.6 }

function wav(samples) {
  const data = Buffer.alloc(44 + samples.length * 2)
  data.write('RIFF', 0); data.writeUInt32LE(36 + samples.length * 2, 4); data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(RATE, 24)
  data.writeUInt32LE(RATE * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34)
  data.write('data', 36); data.writeUInt32LE(samples.length * 2, 40)
  samples.forEach((s, i) => data.writeInt16LE(Math.round(s * 32767), 44 + i * 2))
  return data
}

mkdirSync(out, { recursive: true })
for (const [name, [seconds, play]] of Object.entries(sounds)) {
  seed = 7
  const mix = new Float64Array(Math.round(seconds * RATE))
  play(mix)
  const fade = 0.04 * RATE
  for (let i = 0; i < fade; i++) mix[mix.length - 1 - i] *= i / fade
  const loudest = mix.reduce((m, s) => Math.max(m, Math.abs(s)), 0)
  writeFileSync(join(out, `${name}.wav`), wav(mix.map((s) => (s / loudest) * (PEAK[name] ?? 0.6))))
}
