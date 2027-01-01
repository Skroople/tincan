import { Maximize, Volume2 } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import type { Session, SessionState } from '../lib/session'

/** Shared screens and cameras. Their screen is the largest, then their camera. */
export function Stage({ session, state, them, sharedVolume, onSharedVolume }: {
  session: Session; state: SessionState; them: string; sharedVolume: number; onSharedVolume(volume: number): void
}) {
  const { peer, camera, screen, stats } = state
  const tiles: ReactNode[] = []
  if (peer.screen) {
    tiles.push(
      <Tile key="their-screen" stream={session.remote.screen} label={`${them}'s screen`} fit="contain"
        note={stats?.width ? `${stats.width} × ${stats.height}, ${stats.fps} fps` : 'Loading'}>
        <label className="shared-volume"><Volume2 size={17} aria-hidden="true" /><span className="hidden">Volume of shared sound</span>
          <input type="range" min={0} max={4} step={0.05} value={sharedVolume} title={`Shared sound ${Math.round(sharedVolume * 100)}%`} onChange={(e) => onSharedVolume(Number(e.target.value))} />
        </label>
      </Tile>
    )
  }
  if (peer.camera) tiles.push(<Tile key="their-camera" stream={session.remote.camera} label={them} />)
  if (camera) tiles.push(<Tile key="my-camera" stream={camera} label="You" mirrored />)
  if (screen) {
    const { width, height } = screen.getVideoTracks()[0]?.getSettings() ?? {}
    tiles.push(
      <div key="my-screen" className="tile sharing">
        <p>You are sharing your screen{width ? ` at ${width} × ${height}` : ''}.</p>
        <button onClick={() => void session.stopScreen()}>Stop sharing</button>
      </div>
    )
  }
  return <section className="stage" aria-label="Video" data-count={tiles.length}>{tiles}</section>
}

function Tile({ stream, label, note, fit = 'cover', mirrored, children }: {
  stream: MediaStream; label: string; note?: string; fit?: 'cover' | 'contain'; mirrored?: boolean; children?: ReactNode
}) {
  const video = useRef<HTMLVideoElement>(null)
  const tile = useRef<HTMLDivElement>(null)
  useEffect(() => {
    video.current!.srcObject = stream
    void video.current!.play().catch(() => {})
  }, [stream])
  const fullScreen = () => void (document.fullscreenElement ? document.exitFullscreen() : tile.current!.requestFullscreen())
  return (
    <div className="tile" ref={tile} onDoubleClick={fullScreen}>
      {/* Sound plays separately, so the volume and speaker settings apply to it. */}
      <video ref={video} muted playsInline style={{ objectFit: fit }} data-mirrored={mirrored} />
      <div className="caption"><span>{label}</span>{note && <span className="note">{note}</span>}</div>
      {children}
      <button className="control" aria-label="Full screen" title="Full screen" onClick={fullScreen}><Maximize /></button>
    </div>
  )
}
