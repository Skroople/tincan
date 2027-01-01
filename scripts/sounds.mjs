// Makes every sound effect in code, so there are no samples to license.
// Run with `npm run sounds`. Another output folder can be given for comparing.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const RATE = 48000
const [out = 'src/renderer/src/sounds'] = process.argv.slice(2)

let seed = 7
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
const midi = (note) => 440 * 2 ** ((note - 69) / 12)

/** Adds `value(t, i)` to the mix from `at` seconds on. */
function add(mix, at, seconds, value) {
  const start = Math.round(at * RATE)
  const count = Math.min(Math.round(seconds * RATE), mix.length - start)
  for (let i = 0; i < count; i++) mix[start + i] += value(i / RATE, i)
}

/** A metal tine: a pure note with two quiet, quickly fading overtones, and the soft thud of the thumb. */
function kalimba(mix, at, note, gain, decay) {
  const hz = midi(note)
  const partials = [[1, 1, 1], [2.01, 0.16, 0.45], [5.4, 0.09, 0.12]]
  let thud = 0
  add(mix, at, decay * 5, (t) => {
    thud += 0.06 * (noise() - thud)
    let value = thud * 1.2 * Math.exp(-t / 0.008)
    for (const [ratio, level, length] of partials) {
      value += level * Math.sin(2 * Math.PI * hz * ratio * t) * Math.exp(-t / (decay * 0.45 * length))
    }
    return value * gain * Math.min(1, t / 0.003)
  })
}

/** Karplus-Strong string: a burst of noise circling a delay line that softens it on every pass. */
function string(mix, at, note, gain, decay) {
  const period = RATE / midi(note) - 0.5
  const size = Math.floor(period)
  const fraction = period - size
  const line = Float64Array.from({ length: size + 1 }, noise)
  // Nylon under a fingertip starts soft. Low strings need more smoothing, or their start buzzes.
  for (let pass = 0; pass < period / 10; pass++) for (let i = 1; i < line.length; i++) line[i] = 0.5 * (line[i] + line[i - 1])
  const loss = 0.001 ** (1 / (midi(note) * decay * 1.6))
  let pos = 0
  let last = 0
  add(mix, at, decay * 2.2, (t) => {
    const next = (pos + 1) % line.length
    const value = line[pos] * (1 - fraction) + line[next] * fraction
    line[pos] = loss * 0.5 * (value + last)
    last = value
    pos = next
    return value * gain * 1.6 * Math.min(1, t / 0.002)
  })
}

/** A knuckle on a can: a few unrelated pitches that die out quickly. */
function tin(mix, at, note, gain, decay) {
  const hz = midi(note)
  add(mix, at, decay * 4, (t) => {
    let value = 0
    for (const [ratio, level] of [[1, 1], [1.67, 0.5], [2.73, 0.28]]) {
      value += level * Math.sin(2 * Math.PI * hz * ratio * t) * Math.exp((-t / (decay * 0.5)) * ratio)
    }
    return value * gain * Math.min(1, t / 0.0015)
  })
}

/** Breath: noise through a band around the note, swelling and fading. */
function air(mix, at, note, gain, decay) {
  const turn = (2 * Math.PI * midi(note)) / RATE
  let [low, band] = [0, 0]
  add(mix, at, decay * 1.5, (t) => {
    low += turn * band
    band += turn * (noise() - low - 0.5 * band)
    return band * gain * 0.5 * Math.sin(Math.PI * Math.min(1, t / (decay * 1.5))) ** 2
  })
}

/** One small warm room around everything: a few short echoes that lose their treble. */
function room(mix) {
  const wet = new Float64Array(mix.length)
  for (const [ms, back] of [[23.1, 0.62], [29.7, 0.58], [37.3, 0.54], [41.9, 0.5]]) {
    const line = new Float64Array(Math.round((ms / 1000) * RATE))
    let soft = 0
    for (let i = 0, p = 0; i < mix.length; i++, p = (p + 1) % line.length) {
      const echo = line[p]
      soft += 0.22 * (echo - soft)
      line[p] = mix[i] + soft * back
      wet[i] += echo
    }
  }
  for (let i = 0; i < mix.length; i++) mix[i] += wet[i] * 0.07
}

const play = { k: kalimba, s: string, t: tin, a: air }

// seconds, loudest point, then notes as [start, instrument, midi note, gain, decay].
// Around D major. Up means on, down means off. The score was written and judged with Gemini.
const sounds = {
  ring: [2.8, 0.58, [[0, 't', 62, 0.22, 0.12], [0.02, 'k', 69, 0.72, 0.55], [0.18, 'k', 76, 0.65, 0.6], [0.18, 's', 64, 0.35, 0.7],
    [0.95, 'k', 73, 0.68, 0.55], [1.1, 'a', 69, 0.15, 0.6], [1.11, 'k', 69, 0.6, 0.85], [1.11, 's', 62, 0.35, 0.95]]],
  calling: [2.4, 0.35, [[0, 'a', 62, 0.18, 0.45], [0.04, 's', 62, 0.65, 0.85], [0.36, 'k', 69, 0.48, 0.95]]],
  join: [1.1, 0.48, [[0, 't', 62, 0.25, 0.08], [0.01, 's', 62, 0.55, 0.45], [0.11, 'k', 66, 0.62, 0.45], [0.22, 'k', 69, 0.72, 0.65], [0.22, 'a', 69, 0.18, 0.4]]],
  leave: [1.1, 0.42, [[0, 'k', 69, 0.65, 0.4], [0.12, 'k', 66, 0.55, 0.4], [0.24, 's', 62, 0.52, 0.65], [0.26, 't', 57, 0.2, 0.1]]],
  mute: [0.35, 0.38, [[0, 't', 86, 0.16, 0.03], [0, 'k', 67, 0.45, 0.12], [0.06, 't', 55, 0.3, 0.08], [0.07, 'k', 62, 0.5, 0.18]]],
  unmute: [0.35, 0.3, [[0, 't', 55, 0.28, 0.07], [0.01, 'k', 62, 0.45, 0.12], [0.07, 'k', 67, 0.52, 0.2], [0.07, 'a', 67, 0.14, 0.15]]],
  deafen: [0.65, 0.36, [[0, 's', 64, 0.52, 0.22], [0.05, 'a', 52, 0.22, 0.35], [0.09, 's', 57, 0.58, 0.32], [0.11, 't', 50, 0.35, 0.12]]],
  undeafen: [0.75, 0.38, [[0, 'a', 58, 0.25, 0.4], [0.02, 's', 57, 0.5, 0.25], [0.08, 's', 64, 0.55, 0.3], [0.14, 'k', 71, 0.55, 0.4]]],
  message: [0.4, 0.34, [[0, 't', 60, 0.26, 0.07], [0.01, 's', 64, 0.48, 0.16], [0.08, 'k', 69, 0.42, 0.18]]],
  'share-start': [0.9, 0.45, [[0, 'a', 64, 0.22, 0.4], [0.02, 's', 62, 0.55, 0.38], [0.12, 's', 69, 0.6, 0.42], [0.22, 'k', 74, 0.65, 0.55], [0.22, 't', 69, 0.22, 0.09]]],
  'share-stop': [0.85, 0.42, [[0, 't', 88, 0.1, 0.03], [0, 'k', 74, 0.62, 0.3], [0.11, 's', 69, 0.5, 0.3], [0.22, 's', 62, 0.4, 0.4]]],
  // The only sour chord in the set, knocked four times, so it never passes for someone leaving.
  lost: [1.3, 0.48, [0, 0.13, 0.55, 0.68].flatMap((at) => [[at, 'k', 66, 0.5, 0.14], [at, 'k', 60, 0.5, 0.16], [at, 't', 72, 0.16, 0.05]])],
  done: [1.25, 0.46, [[0, 't', 62, 0.24, 0.09], [0.01, 's', 62, 0.55, 0.5], [0.11, 's', 66, 0.55, 0.5], [0.22, 'k', 69, 0.65, 0.6], [0.34, 'k', 74, 0.68, 0.75], [0.34, 'a', 69, 0.16, 0.45]]]
}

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
for (const [name, [seconds, peak, notes]] of Object.entries(sounds)) {
  seed = 7
  const mix = new Float64Array(Math.round(seconds * RATE))
  for (const [at, instrument, note, gain, decay] of notes) play[instrument](mix, at, note, gain, decay)
  room(mix)
  const fade = 0.06 * RATE
  for (let i = 0; i < fade; i++) mix[mix.length - 1 - i] *= i / fade
  const loudest = mix.reduce((m, s) => Math.max(m, Math.abs(s)), 0)
  writeFileSync(join(out, `${name}.wav`), wav(mix.map((s) => (s / loudest) * peak)))
}
