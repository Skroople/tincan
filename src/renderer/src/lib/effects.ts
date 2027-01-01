const files = import.meta.glob<string>('../sounds/*.wav', { eager: true, query: '?url', import: 'default' })
export type Effect =
  | 'ring' | 'calling' | 'join' | 'leave' | 'mute' | 'unmute' | 'deafen' | 'undeafen' | 'message' | 'share-start' | 'share-stop'
  | 'lost' | 'done'

let volume = 0.5
let speaker = 'default'
let looping: HTMLAudioElement | null = null

export function setEffects(nextVolume: number, nextSpeaker: string) {
  volume = nextVolume
  speaker = nextSpeaker
}

export function playEffect(name: Effect, loop = false) {
  const audio = new Audio(files[`../sounds/${name}.wav`])
  audio.volume = volume
  audio.loop = loop
  if (loop) {
    stopLoop()
    looping = audio
  }
  // A speaker that is unplugged falls back to the default one.
  void audio.setSinkId(speaker).catch(() => {}).then(() => { if (!loop || looping === audio) return audio.play() }).catch(() => {})
}

export function stopLoop() {
  looping?.pause()
  looping = null
}
