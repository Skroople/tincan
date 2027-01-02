import type { VoiceLink, VoiceRtc } from './call'
import { LINES } from './call-messages'
import { CONNECT_MS, LOST_MS, describe, dropConnection, newConnection } from './link'

const LIMITS = { maxBitrate: 64_000, priority: 'high', networkPriority: 'high' } as const

/** A voice connection. The guest asks for all lines at once, and only the tracks on them change during a call. */
class RtcVoice implements VoiceLink {
  readonly pc = newConnection()
  incoming: MediaStreamTrack[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private over = false
  private gone = () => {}
  private settle!: { ok(): void; no(error: Error): void }
  readonly connected = new Promise<void>((ok, no) => { this.settle = { ok, no } })

  constructor() {
    this.connected.catch(() => {})
    this.pc.onconnectionstatechange = () => {
      const { connectionState } = this.pc
      if (connectionState === 'failed' || connectionState === 'closed') this.fail()
      if (connectionState === 'disconnected') this.wait(LOST_MS)
      if (connectionState === 'connected') { clearTimeout(this.timer); this.settle.ok() }
    }
  }
  wait(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.fail(), ms)
  }
  lost(then: () => void) { this.gone = then }
  send(line: number, track: MediaStreamTrack | null) {
    this.pc.getTransceivers()[line].sender.replaceTrack(track).catch((e) => { if (!this.over) console.warn('voice line', line, e) })
  }
  private fail() {
    if (this.over) return
    this.close()
    this.gone()
  }
  close() {
    this.over = true
    clearTimeout(this.timer)
    this.settle.no(new Error('no-connection'))
    dropConnection(this.pc)
  }
}

export const voiceRtc: VoiceRtc = {
  async offer(mine) {
    const link = new RtcVoice(), { pc } = link
    pc.addTransceiver(mine ?? 'audio', { direction: 'sendrecv', sendEncodings: [LIMITS] })
    for (let n = 1; n < LINES; n++) pc.addTransceiver('audio', { direction: 'recvonly' })
    return {
      sdp: await describe(pc),
      cancel: () => link.close(),
      accept: async (sdp) => {
        link.wait(CONNECT_MS)
        await pc.setRemoteDescription({ type: 'answer', sdp })
        link.incoming = pc.getTransceivers().map((t) => t.receiver.track)
        await link.connected
        return link
      }
    }
  },
  async answer(sdp) {
    const link = new RtcVoice(), { pc } = link
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp })
      const lines = pc.getTransceivers()
      if (lines.length !== LINES || lines.some((t) => t.receiver.track.kind !== 'audio')) throw new Error('bad-offer')
      lines.forEach((t, n) => { t.direction = n ? 'sendonly' : 'sendrecv' })
      const answer = await describe(pc)
      for (const { sender } of lines) {
        const params = sender.getParameters()
        for (const encoding of params.encodings) Object.assign(encoding, LIMITS)
        await sender.setParameters(params).catch((e) => console.warn('voice limits', e))
      }
      link.incoming = [lines[0].receiver.track]
      link.wait(CONNECT_MS)
      return { sdp: answer, link }
    } catch (error) {
      link.close()
      throw error
    }
  }
}
