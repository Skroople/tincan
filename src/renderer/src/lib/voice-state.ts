export interface VoiceState {
  muted: boolean
  deafened: boolean
  pushToTalk: boolean
  /** The push-to-talk key is held down. */
  held: boolean
}
export type VoiceAction =
  | { a: 'toggle-mute' } | { a: 'toggle-deafen' } | { a: 'hold'; down: boolean } | { a: 'push-to-talk'; on: boolean }

export const initialVoice: VoiceState = { muted: false, deafened: false, pushToTalk: false, held: false }

export function voice(state: VoiceState, action: VoiceAction): VoiceState {
  switch (action.a) {
    // Unmuting while deafened also undeafens: nobody wants to talk without hearing the answer.
    case 'toggle-mute':
      return state.deafened ? { ...state, deafened: false, muted: false } : { ...state, muted: !state.muted }
    // `muted` is left alone, so undeafening brings back the earlier choice.
    case 'toggle-deafen': return { ...state, deafened: !state.deafened }
    case 'hold': return { ...state, held: action.down }
    case 'push-to-talk': return { ...state, pushToTalk: action.on, held: false }
  }
}

export const isMuted = (s: VoiceState) => s.muted || s.deafened
/** Whether the microphone may send at all. Voice activation decides the rest. */
export const micOpen = (s: VoiceState) => !isMuted(s) && (!s.pushToTalk || s.held)
