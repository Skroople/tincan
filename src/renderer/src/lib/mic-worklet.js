// Applies input volume, opens and closes the microphone, and reports the level.
const HOLD_SECONDS = 0.3

class Mic extends AudioWorkletProcessor {
  constructor() {
    super()
    this.volume = 1
    this.threshold = -Infinity // dB; -Infinity means always open
    this.allowed = false
    this.gain = 0
    this.openUntil = 0
    this.peak = 0
    this.nextReport = 0
    this.port.onmessage = (e) => Object.assign(this, e.data)
  }
  process([input], [output]) {
    const samples = input[0]
    if (!samples) return true
    let sum = 0
    for (const s of samples) sum += s * s
    const level = Math.sqrt(sum / samples.length) * this.volume
    const db = level > 0 ? 20 * Math.log10(level) : -Infinity
    if (db >= this.threshold) this.openUntil = currentTime + HOLD_SECONDS
    const open = this.allowed && currentTime < this.openUntil
    const target = open ? this.volume : 0
    const step = 1 / (sampleRate * (open ? 0.005 : 0.04)) // opens in 5 ms, closes in 40 ms
    for (let i = 0; i < samples.length; i++) {
      this.gain = this.gain < target ? Math.min(target, this.gain + step) : Math.max(target, this.gain - step)
      const value = Math.max(-1, Math.min(1, samples[i] * this.gain))
      for (const channel of output) channel[i] = value
    }
    this.peak = Math.max(this.peak, level)
    if (currentTime >= this.nextReport) {
      this.port.postMessage({ db: this.peak > 0 ? 20 * Math.log10(this.peak) : -100, open })
      this.peak = 0
      this.nextReport = currentTime + 0.05
    }
    return true
  }
}
registerProcessor('mic', Mic)
