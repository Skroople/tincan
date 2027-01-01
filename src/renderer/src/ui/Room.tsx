import { HeadphoneOff, Maximize, MicOff, MonitorUp } from 'lucide-react'
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'

/** Turns a level in dB into 0 to 1, where normal speech is around the middle. */
const strength = (db: number) => Math.max(0, Math.min(1, (db + 55) / 45))

/** The colours of both people, for everything inside. */
export const colours = (you: number | null, them: number) => ({ '--you-hue': you ?? 150, '--them-hue': them }) as CSSProperties

/** Both people. A tile gets an outline in its person's colour while they talk, and theirs pulses while it rings. */
export function People({ levels, ringing, many, children }: {
  levels?: { mine: number; theirs: number }; ringing?: boolean
  /** More than two people, in two columns. */
  many?: boolean; children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!levels && !ringing) return
    const { style } = box.current!
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    let you = 0
    let them = 0
    let frame = 0
    // Rises fast and falls slowly, so speech looks like one movement instead of a flicker.
    const follow = (now: number, goal: number) => now + (goal - now) * (goal > now ? 0.3 : 0.08)
    const shown = (level: number) => String(still.matches ? (level > 0.05 ? 1 : 0) : Math.round(level * 1000) / 1000)
    const paint = (time: number) => {
      you = follow(you, strength(levels?.mine ?? -100))
      them = follow(them, ringing ? 0.3 + 0.25 * Math.sin(time / 320) : strength(levels?.theirs ?? -100))
      style.setProperty('--you-level', shown(you))
      style.setProperty('--them-level', shown(them))
      frame = requestAnimationFrame(paint)
    }
    frame = requestAnimationFrame(paint)
    return () => {
      cancelAnimationFrame(frame)
      style.removeProperty('--you-level')
      style.removeProperty('--them-level')
    }
  }, [levels, ringing])
  return <div className="people" data-many={many} ref={box}>{children}</div>
}

export function Person({ name, side, note, away, camera, muted, deafened, sharing }: {
  name: string; side?: 'you' | 'them'; note?: string; away?: boolean; camera?: MediaStream | null; muted?: boolean; deafened?: boolean; sharing?: boolean
}) {
  return (
    <div className={`tile person ${side ?? ''}`} data-away={away} data-camera={!!camera}>
      {camera && <Picture stream={camera} mirrored={side === 'you'} />}
      <div className="label">
        <strong title={name}>{name}</strong>
        <span className="status">
          {note}
          {sharing && <MonitorUp size={18} aria-label="Sharing the screen" />}
          {deafened ? <HeadphoneOff size={18} aria-label="Deafened" /> : muted ? <MicOff size={18} aria-label="Muted" /> : null}
        </span>
      </div>
    </div>
  )
}

/** Video that fills its tile. Sound plays separately, so the volume and speaker settings apply to it. */
export function Picture({ stream, mirrored, whole }: { stream: MediaStream; mirrored?: boolean; whole?: boolean }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    video.current!.srcObject = stream
    void video.current!.play().catch(() => {})
  }, [stream])
  const fullScreen = () => void (document.fullscreenElement ? document.exitFullscreen() : video.current!.closest('.tile')!.requestFullscreen())
  return (
    <>
      <video ref={video} muted playsInline data-mirrored={mirrored} data-whole={whole} onDoubleClick={fullScreen} />
      <button className="control over" aria-label="Full screen" title="Full screen" onClick={fullScreen}><Maximize /></button>
    </>
  )
}
