/** Plays the sound of someone else's shared screen. It can be made louder than it is, because captured sound can be quiet. */
export class SharedSound {
  private playing: { audio: HTMLAudioElement; gain: GainNode; stop(): void } | null = null
  private output = { shared: 1, volume: 1, speakerId: 'default', deafened: false }

  play(stream: MediaStream | null) {
    this.playing?.stop()
    this.playing = null
    if (!stream) return
    const context = new AudioContext(), gain = context.createGain(), boosted = context.createMediaStreamDestination()
    context.createMediaStreamSource(stream).connect(gain).connect(boosted)
    // Chromium delivers a remote track to Web Audio only while some element also plays it.
    const pull = new Audio(), audio = new Audio()
    pull.muted = true
    pull.srcObject = stream
    audio.srcObject = boosted.stream
    for (const a of [pull, audio]) void a.play().catch(() => {})
    navigator.mediaDevices.addEventListener('devicechange', this.apply)
    this.playing = { audio, gain, stop: () => {
      navigator.mediaDevices.removeEventListener('devicechange', this.apply)
      pull.srcObject = audio.srcObject = null
      void context.close()
    } }
    this.apply()
  }

  route(output: { shared: number; volume: number; speakerId: string; deafened: boolean }) {
    this.output = output
    this.apply()
  }
  private apply = () => {
    if (!this.playing) return
    const { shared, volume, speakerId, deafened } = this.output, { audio, gain } = this.playing
    gain.gain.value = shared
    audio.volume = volume
    audio.muted = deafened
    void audio.setSinkId(speakerId).catch(() => audio.setSinkId(''))
  }
}
