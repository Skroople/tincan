interface Voice { audio: HTMLAudioElement; source: MediaStreamAudioSourceNode; ear: AnalyserNode; aloud: boolean }

/** Plays the voices of a group call and measures how loud each one is. */
export class Voices {
  private context: AudioContext | null = null
  private all = new Map<string, Voice>()
  private output = { volume: 1, speakerId: 'default', deafened: false }
  private samples = new Float32Array(1024)

  /**
   * A voice that is not aloud still gets an element: Chromium passes a received voice on, to Web Audio or to another
   * person, only while some element plays it.
   */
  set(id: string, track: MediaStreamTrack | null, aloud: boolean) {
    const before = this.all.get(id), stream = track && new MediaStream([track])
    if (before) {
      before.audio.srcObject = null
      before.source.disconnect()
      this.all.delete(id)
    }
    if (stream) {
      if (!this.context) {
        this.context = new AudioContext()
        navigator.mediaDevices.addEventListener('devicechange', this.useSpeaker)
      }
      const audio = new Audio(), source = this.context.createMediaStreamSource(stream), ear = this.context.createAnalyser()
      ear.fftSize = this.samples.length
      source.connect(ear)
      audio.srcObject = stream
      const voice = { audio, source, ear, aloud }
      this.all.set(id, voice)
      this.apply(voice)
      void audio.setSinkId(this.output.speakerId).catch(() => {}).then(() => audio.play()).catch(() => {})
    }
    if (!this.all.size) this.close()
  }

  /** In dB, -100 when silent. */
  level(id: string) {
    const voice = this.all.get(id)
    if (!voice) return -100
    voice.ear.getFloatTimeDomainData(this.samples)
    const level = Math.sqrt(this.samples.reduce((sum, s) => sum + s * s, 0) / this.samples.length)
    return level > 0 ? 20 * Math.log10(level) : -100
  }

  route(output: { volume: number; speakerId: string; deafened: boolean }) {
    this.output = output
    for (const voice of this.all.values()) this.apply(voice)
    this.useSpeaker()
  }
  /** A speaker that is unplugged falls back to the default one, and is used again when it is back. */
  private useSpeaker = () => {
    for (const { audio } of this.all.values()) void audio.setSinkId(this.output.speakerId).catch(() => audio.setSinkId(''))
  }
  private apply({ audio, aloud }: Voice) {
    audio.volume = this.output.volume
    audio.muted = !aloud || this.output.deafened
  }

  close() {
    for (const { audio, source } of this.all.values()) { audio.srcObject = null; source.disconnect() }
    this.all.clear()
    if (this.context) navigator.mediaDevices.removeEventListener('devicechange', this.useSpeaker)
    void this.context?.close()
    this.context = null
  }
}
