import { screenLimits, stereoSound } from '../call'
import { LINES } from './call-messages'
import { CONNECT_MS, describe } from './link'
import { RtcLink } from './rtc-link'
import type { Sending, VideoLink, VideoRtc } from './video'

const MBPS = 1_000_000
// After the cameras of the others. The program on the host's PC expects this order.
const SCREEN_IN = LINES, SOUND_IN = LINES + 1, CAMERA_OUT = LINES + 2, SCREEN_OUT = LINES + 3, SOUND_OUT = LINES + 4
type Limits = { maxBitrate: number; maxFramerate: number; scaleResolutionDownBy: number; active: boolean }

/** The two sizes of a screen of this height. The small one is for connections that cannot carry the large one. */
export function screenSizes(choice: Sending['choice'], height: number): { s: Limits; l: Limits } {
  const large = screenLimits(choice, false), small = choice.height > 720 ? { height: 720, mbps: 3 } : { height: 360, mbps: 1 }
  return {
    s: { maxBitrate: small.mbps * MBPS, maxFramerate: 30, scaleResolutionDownBy: Math.max(1, height / small.height), active: true },
    l: { maxBitrate: large.maxBitrate, maxFramerate: choice.fps, scaleResolutionDownBy: Math.max(1, height / choice.height), active: true }
  }
}
const cameraSizes = (height: number, large: boolean): { s: Limits; l: Limits } => ({
  s: { maxBitrate: 0.35 * MBPS, maxFramerate: 30, scaleResolutionDownBy: Math.max(1, height / 360), active: true },
  l: { maxBitrate: 1.5 * MBPS, maxFramerate: 30, scaleResolutionDownBy: Math.max(1, height / 720), active: large }
})

class RtcVideo extends RtcLink implements VideoLink {
  cameras: MediaStream[] = []
  screen = new MediaStream()
  /** One change after the other, because each one reads what the one before wrote. */
  private changes = Promise.resolve()

  send(what: Sending) {
    this.changes = this.changes.then(() => this.put(what)).catch((e) => { if (!this.over) console.warn('group video', e) })
  }
  private async put({ camera, cameraLarge, screen, choice }: Sending) {
    const lines = this.pc.getTransceivers()
    const face = camera?.getVideoTracks()[0] ?? null, picture = screen?.getVideoTracks()[0] ?? null
    if (picture) picture.contentHint = choice.fps === 60 ? 'motion' : 'detail'
    if (face) await this.limit(lines[CAMERA_OUT].sender, cameraSizes(face.getSettings().height ?? 720, cameraLarge))
    if (picture) await this.limit(lines[SCREEN_OUT].sender, screenSizes(choice, picture.getSettings().height ?? choice.height))
    await lines[CAMERA_OUT].sender.replaceTrack(face)
    await lines[SCREEN_OUT].sender.replaceTrack(picture)
    await lines[SOUND_OUT].sender.replaceTrack(screen?.getAudioTracks()[0] ?? null)
  }
  private async limit(sender: RTCRtpSender, sizes: { s: Limits; l: Limits }) {
    const params = sender.getParameters()
    for (const encoding of params.encodings) Object.assign(encoding, sizes[encoding.rid as 's' | 'l'])
    await sender.setParameters(params)
  }
  async measure() {
    const all = [...(await this.pc.getTransceivers()[SCREEN_IN].receiver.getStats()).values()]
    const video = all.find((r) => r.type === 'inbound-rtp')
    return { width: video?.frameWidth ?? 0, height: video?.frameHeight ?? 0, fps: Math.round(video?.framesPerSecond ?? 0) }
  }
}

export const videoRtc: VideoRtc = {
  async offer() {
    const link = new RtcVideo(), { pc } = link
    // Every PC can show H.264, and most graphics cards make it, so nobody has to convert anything.
    const codecs = RTCRtpSender.getCapabilities('video')!.codecs.filter(({ mimeType }) => /\/(h264|rtx)$/i.test(mimeType))
    for (let n = 0; n <= SCREEN_IN; n++) pc.addTransceiver('video', { direction: 'recvonly' }).setCodecPreferences(codecs)
    pc.addTransceiver('audio', { direction: 'recvonly' })
    for (let n = CAMERA_OUT; n <= SCREEN_OUT; n++) {
      pc.addTransceiver('video', { direction: 'sendonly', sendEncodings: [{ rid: 's' }, { rid: 'l' }] }).setCodecPreferences(codecs)
    }
    pc.addTransceiver('audio', { direction: 'sendonly', sendEncodings: [{ maxBitrate: 192_000 }] })
    const stereo = (sdp: string) => stereoSound(stereoSound(sdp, SOUND_IN), SOUND_OUT)
    return {
      sdp: await describe(pc, stereo),
      cancel: () => link.close(),
      accept: async (sdp) => {
        link.wait(CONNECT_MS)
        await pc.setRemoteDescription({ type: 'answer', sdp: stereo(sdp) })
        const tracks = pc.getTransceivers().map((t) => t.receiver.track)
        link.cameras = tracks.slice(0, LINES).map((t) => new MediaStream([t]))
        link.screen = new MediaStream([tracks[SCREEN_IN], tracks[SOUND_IN]])
        await link.connected
        return link
      }
    }
  }
}
