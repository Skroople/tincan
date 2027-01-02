import type { ScreenChoice } from '../../../../shared/app'

export function openCamera(cameraId: string) {
  return navigator.mediaDevices.getUserMedia({
    video: { deviceId: cameraId ? { ideal: cameraId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
  })
}

export async function openScreen(sourceId: string, choice: ScreenChoice) {
  await window.tincan.chooseScreen(sourceId, choice.sound)
  const screen = await navigator.mediaDevices.getDisplayMedia({
    video: {
      width: { max: Math.ceil((choice.height * 16) / 9) }, height: { max: choice.height }, frameRate: { ideal: choice.fps, max: choice.fps }
    },
    // Leaves out the call itself, so they do not hear their own voice come back.
    audio: choice.sound && {
      restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2
    } as MediaTrackConstraints
  })
  if (choice.fps === 60) await smootherVideo(screen, sourceId, choice)
  return screen
}
export const screenProblem = (choice: ScreenChoice) => choice.sound
  ? 'Screen sharing could not start. Try again without sound.'
  : 'Screen sharing could not start. Check that Tincan is allowed to record the screen.'

/**
 * Measured on Windows with a 200 Hz monitor: getDisplayMedia stays at 50 fps however much is requested, while
 * Electron's older call gives 60 when asked for 120. So the picture comes from there and the sound stays.
 */
async function smootherVideo(screen: MediaStream, sourceId: string, { height }: ScreenChoice) {
  if ((await window.tincan.platform()).os !== 'windows') return
  const mandatory = {
    chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxFrameRate: 120, minFrameRate: 120,
    maxWidth: Math.ceil((height * 16) / 9), maxHeight: height
  }
  const faster = await navigator.mediaDevices.getUserMedia({ video: { mandatory } as MediaTrackConstraints }).catch(() => null)
  if (!faster) return
  for (const track of screen.getVideoTracks()) { track.stop(); screen.removeTrack(track) }
  screen.addTrack(faster.getVideoTracks()[0])
}
