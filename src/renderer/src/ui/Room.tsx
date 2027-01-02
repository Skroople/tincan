import { HeadphoneOff, Maximize, MicOff, MonitorUp, Volume2 } from 'lucide-react'
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'

/** Turns a level in dB into 0 to 1, where normal speech is around the middle. */
const strength = (db: number) => Math.max(0, Math.min(1, (db + 55) / 45))

/** The colours of both people, for everything inside. */
export const colours = (you: number | null, them: number) => ({ '--you-hue': you ?? 150, '--them-hue': them }) as CSSProperties

/** Writes each level into its CSS variable on every frame, until the returned function runs. */
function follow(box: HTMLElement, goals: Record<string, (time: number) => number>) {
  const still = matchMedia('(prefers-reduced-motion: reduce)')
  const now: Record<string, number> = {}
  let frame = 0
  const paint = (time: number) => {
    for (const [name, goal] of Object.entries(goals)) {
      const before = now[name] ?? 0, next = goal(time)
      // Rises fast and falls slowly, so speech looks like one movement instead of a flicker.
      const level = (now[name] = before + (next - before) * (next > before ? 0.3 : 0.08))
      box.style.setProperty(name, String(still.matches ? (level > 0.05 ? 1 : 0) : Math.round(level * 1000) / 1000))
    }
    frame = requestAnimationFrame(paint)
  }
  frame = requestAnimationFrame(paint)
  return () => {
    cancelAnimationFrame(frame)
    for (const name of Object.keys(goals)) box.style.removeProperty(name)
  }
}

/** Both people. A tile gets an outline in its person's colour while they talk, and theirs pulses while it rings. */
export function People({ levels, ringing, many, children }: {
  levels?: { mine: number; theirs: number }; ringing?: boolean
  /** More than two people, in two columns. */
  many?: boolean; children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!levels && !ringing) return
    return follow(box.current!, {
      '--you-level': () => strength(levels?.mine ?? -100),
      '--them-level': (time) => (ringing ? 0.3 + 0.25 * Math.sin(time / 320) : strength(levels?.theirs ?? -100))
    })
  }, [levels, ringing])
  return <div className="people" data-many={many} ref={box}>{children}</div>
}

export function Person({ name, side, note, away, camera, muted, deafened, sharing, id, hue, level, you }: {
  /** In a group: who it is, their colour, and how loud they are in dB while they are in the call. */
  id?: string; hue?: number; level?: (id: string) => number; you?: boolean
  name: string; side?: 'you' | 'them'; note?: string; away?: boolean; camera?: MediaStream | null; muted?: boolean; deafened?: boolean; sharing?: boolean
}) {
  const tile = useRef<HTMLDivElement>(null)
  useEffect(() => (id && level ? follow(tile.current!, { '--level': () => strength(level(id)) }) : undefined), [id, level])
  return (
    <div ref={tile} className={`tile person ${side ?? ''}`} data-away={away} data-camera={!!camera}
      style={id ? { '--own-hue': hue, viewTransitionName: `person-${id}` } as CSSProperties : undefined}>
      {camera && <Picture stream={camera} mirrored={you || side === 'you'} />}
      <div className="label">
        <strong title={name}>{name}</strong>
        <span className="status">
          {note && <span className="what" title={note}>{note}</span>}
          {sharing && <MonitorUp size={18} aria-label="Sharing the screen" />}
          {deafened ? <HeadphoneOff size={18} aria-label="Deafened" /> : muted ? <MicOff size={18} aria-label="Muted" /> : null}
        </span>
      </div>
    </div>
  )
}

/** Someone else's shared screen. `size` is what arrives of it. */
export function Stage({ stream, name, size, volume, onVolume }: {
  stream: MediaStream; name: string; size: { width: number; height: number; fps: number } | null; volume: number; onVolume(volume: number): void
}) {
  return (
    <div className="tile stage">
      <Picture stream={stream} whole />
      <div className="caption">{name}'s screen <span className="note">{size?.width ? `${size.width} × ${size.height}, ${size.fps} fps` : 'Loading'}</span></div>
      <label className="shared-volume over"><Volume2 size={18} aria-hidden="true" /><span className="hidden">Volume of shared sound</span>
        <input type="range" min={0} max={4} step={0.05} value={volume} title={`Shared sound ${Math.round(volume * 100)}%`}
          onChange={(e) => onVolume(Number(e.target.value))} />
      </label>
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
