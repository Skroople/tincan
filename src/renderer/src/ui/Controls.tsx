import { Headphones, HeadphoneOff, Mic, MicOff } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { VoiceAction, VoiceState } from '../lib/voice-state'

export function Control({ label, on, off, disabled, onClick, children }: { label: string; on?: boolean; off?: boolean; disabled?: boolean; onClick(): void; children: ReactNode }) {
  return <button className="control" data-on={on} data-off={off} disabled={disabled} aria-label={label} title={label} onClick={onClick}>{children}</button>
}

export function VoiceControls({ voice, act }: { voice: VoiceState; act(action: VoiceAction): void }) {
  const muted = voice.muted || voice.deafened
  return (
    <>
      <Control label={muted ? 'Unmute' : 'Mute'} off={muted} onClick={() => act({ a: 'toggle-mute' })}>{muted ? <MicOff /> : <Mic />}</Control>
      <Control label={voice.deafened ? 'Undeafen' : 'Deafen'} off={voice.deafened} onClick={() => act({ a: 'toggle-deafen' })}>
        {voice.deafened ? <HeadphoneOff /> : <Headphones />}
      </Control>
    </>
  )
}

/** How long a call has been going on. */
export function Clock({ since, title }: { since: number | null; title?: string }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - (since ?? now)) / 1000))
  const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  return <span className="note" title={title}>{(time[0] ? time : time.slice(1)).map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':')}</span>
}
