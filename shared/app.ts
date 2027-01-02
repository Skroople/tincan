/** Types shared by the main process and the window. */
import type { MemberId } from './protocol'

export interface Binding {
  kind: 'key' | 'mouse'
  code: number
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  label: string
}
export type HotkeyName = 'talk' | 'mute' | 'deafen'
export type Hotkeys = Record<HotkeyName, Binding | null>
export type HotkeyEvent = { name: HotkeyName; down: boolean }

export interface Settings {
  name: string
  /** Colour of your name, 0 to 360. Null until you pick one. */
  hue: number | null
  micId: string
  speakerId: string
  cameraId: string
  /** 1 is unchanged, up to 2. */
  inputVolume: number
  /** 0 to 1. */
  outputVolume: number
  /** Their shared computer sound, up to 4 because captured sound can be quiet. */
  sharedVolume: number
  effectsVolume: number
  noiseSuppression: boolean
  micMode: 'voice' | 'push-to-talk'
  /** Voice activation opens above this level, in dB below full scale. */
  threshold: number
  hotkeys: Hotkeys
  notifications: boolean
  screen: ScreenChoice
  /** The most that video in groups on this PC may upload, in Mbps. 0 for no limit. */
  videoLimit: number
}
export const SCREEN_HEIGHTS = [480, 720, 1080, 1440, 2160] as const
export interface ScreenChoice { height: (typeof SCREEN_HEIGHTS)[number]; fps: 30 | 60; sound: boolean }

export const DEFAULT_SETTINGS: Settings = {
  name: '', hue: null, micId: 'default', speakerId: 'default', cameraId: '', inputVolume: 1, outputVolume: 1, sharedVolume: 1, effectsVolume: 0.5,
  noiseSuppression: true, micMode: 'voice', threshold: -50, hotkeys: { talk: null, mute: null, deafen: null },
  notifications: true, screen: { height: 1080, fps: 60, sound: true }, videoLimit: 0
}

/** What this device needs to open the conversation. Stored encrypted by the system. */
export interface Account { server: string; conversation: string; secret: string; memberToken: string; me: MemberId }

export interface ScreenSource { id: string; name: string; kind: 'screen' | 'window'; thumbnail: string; icon: string | null }

/** The program on the host's PC that passes on cameras and the shared screen of a group call. */
export interface VideoCarrier {
  /** Connects someone. `local` is for the window on this PC. Returns the answer to their offer. */
  join(room: string, id: string, sdp: string, local: boolean): Promise<string>
  /** Whose camera this person gets on each line. */
  lines(room: string, id: string, lines: (string | null)[]): Promise<void>
  screen(room: string, id: string | null): Promise<void>
  leave(room: string, id: string): Promise<void>
  close(room: string): Promise<void>
  /** The limit from the settings starts or stops lowering the quality. */
  onLimited(run: (e: { room: string; limited: boolean }) => void): () => void
}

export type UpdateState = { state: 'none' } | { state: 'ready'; version: string } | { state: 'download'; version: string; url: string }

export interface PlatformInfo {
  os: 'windows' | 'mac' | 'linux'
  version: string
  /** Wayland does not let apps see key releases, so there is no hold-to-talk. */
  holdToTalk: boolean
  screenSound: boolean
}
