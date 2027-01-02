import type { VoiceLink, VoiceRtc } from './call'
import { LINES } from './call-messages'
import { CONNECT_MS, describe } from './link'
import { RtcLink } from './rtc-link'

const LIMITS = { maxBitrate: 64_000, priority: 'high', networkPriority: 'high' } as const

/** The guest asks for all lines at once, and only the tracks on them change during a call. */
class RtcVoice extends RtcLink implements VoiceLink {
  incoming: MediaStreamTrack[] = []
  send(line: number, track: MediaStreamTrack | null) {
    this.pc.getTransceivers()[line].sender.replaceTrack(track).catch((e) => { if (!this.over) console.warn('voice line', line, e) })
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
