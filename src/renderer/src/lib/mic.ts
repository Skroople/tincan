import type { Settings } from '../../../../shared/app'
import workletUrl from './mic-worklet.js?url'

export type MicSettings = Pick<Settings, 'micId' | 'inputVolume' | 'noiseSuppression' | 'micMode' | 'threshold'>
export interface MicLevel { db: number; open: boolean }

/** The microphone after volume, gate and mute. `track` stays the same when the device changes. */
export class Mic {
  readonly track: MediaStreamTrack
  onLevel: (level: MicLevel) => void = () => {}
  onProblem: (message: string) => void = () => {}
  private input: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private allowed = false
  private stopped = false

  private constructor(
    private context: AudioContext, private node: AudioWorkletNode,
    output: MediaStreamAudioDestinationNode, private settings: MicSettings
  ) {
    this.track = output.stream.getAudioTracks()[0]
    node.port.onmessage = (e) => this.onLevel(e.data)
  }

  static async start(settings: MicSettings) {
    const context = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 })
    try {
      await context.audioWorklet.addModule(workletUrl)
      const node = new AudioWorkletNode(context, 'mic', { outputChannelCount: [1] })
      const output = context.createMediaStreamDestination()
      output.channelCount = 1
      node.connect(output)
      const mic = new Mic(context, node, output, settings)
      await mic.listen()
      mic.apply()
      return mic
    } catch (error) {
      await context.close()
      throw error
    }
  }

  /** Opens the chosen device, or the default one when it is gone. */
  private async listen() {
    const audio = (id: string): MediaTrackConstraints => ({
      deviceId: id === 'default' ? undefined : { exact: id },
      echoCancellation: true, autoGainControl: false, noiseSuppression: this.settings.noiseSuppression, channelCount: 1
    })
    const input = await navigator.mediaDevices.getUserMedia({ audio: audio(this.settings.micId) })
      .catch((error) => {
        if (this.settings.micId === 'default' || error.name === 'NotAllowedError') throw error
        return navigator.mediaDevices.getUserMedia({ audio: audio('default') })
      })
    if (this.stopped) return input.getTracks().forEach((t) => t.stop())
    this.source?.disconnect()
    this.input?.getTracks().forEach((t) => t.stop())
    this.input = input
    this.source = this.context.createMediaStreamSource(input)
    this.source.connect(this.node)
    input.getAudioTracks()[0].onended = () => {
      this.listen().catch(() => this.onProblem('Your microphone was disconnected. Choose another one in Settings.'))
    }
  }

  async update(settings: MicSettings) {
    const reopen = settings.micId !== this.settings.micId || settings.noiseSuppression !== this.settings.noiseSuppression
    this.settings = settings
    this.apply()
    if (reopen) await this.listen()
  }

  allow(open: boolean) {
    this.allowed = open
    this.apply()
  }

  private apply() {
    this.node.port.postMessage({
      allowed: this.allowed, volume: this.settings.inputVolume,
      threshold: this.settings.micMode === 'voice' ? this.settings.threshold : -Infinity
    })
  }

  stop() {
    this.stopped = true
    this.input?.getTracks().forEach((t) => { t.onended = null; t.stop() })
    this.track.stop()
    void this.context.close()
  }
}
