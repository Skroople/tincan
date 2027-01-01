import { Headphones, HeadphoneOff, Mic, MicOff, MonitorUp, Phone, PhoneOff, Settings as Gear, Video } from 'lucide-react'
import { useEffect, useState, useSyncExternalStore, type DragEvent, type ReactNode } from 'react'
import type { PlatformInfo, Settings, UpdateState } from '../../../../shared/app'
import { encodeInvite } from '../lib/crypto'
import type { Session, SessionState } from '../lib/session'
import { Composer } from './Composer'
import { Line } from './Line'
import { Messages } from './Messages'
import { ScreenPicker } from './ScreenPicker'
import { SettingsPanel } from './SettingsPanel'
import { Stage } from './Stage'
import { Transfers } from './Transfers'

interface Props {
  session: Session; name: string; settings: Settings; platform: PlatformInfo; keyProblem: string | null
  onSettings(part: Partial<Settings>): void; onRename(name: string): void; onLeave(): Promise<void>
}

export function Conversation(props: Props) {
  const { session, settings, platform } = props
  const state = useSyncExternalStore(session.subscribe, () => session.state)
  const [open, setOpen] = useState<'settings' | 'screen' | null>(null)
  const [update, setUpdate] = useState<UpdateState>({ state: 'none' })
  const [dropping, setDropping] = useState(false)
  const them = session.theirName ?? 'Them'

  useEffect(() => window.tincan.onUpdate(setUpdate), [])
  useEffect(() => window.tincan.onHotkey(({ name, down }) => {
    if (session.state.phase === 'idle') return
    if (name === 'talk') session.act({ a: 'hold', down })
    else if (down) session.act({ a: name === 'mute' ? 'toggle-mute' : 'toggle-deafen' })
  }), [session])

  if (state.replaced) {
    return (
      <main className="start">
        <section>
          <h1>Open on another device</h1>
          <p>You joined this conversation again somewhere else, so this device was signed out.</p>
          <div className="row"><button onClick={props.onLeave}>Use an invite code here</button></div>
        </section>
      </main>
    )
  }

  const drag = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setDropping(e.type === 'dragover')
    if (e.type === 'drop') for (const file of e.dataTransfer.files) void session.sendFile(file)
  }
  const inCall = state.phase !== 'idle' && state.phase !== 'ringing'
  const showing = inCall && (state.peer.screen || state.peer.camera || state.camera || state.screen)

  return (
    <div className="app" data-stage={!!showing} data-dropping={dropping} onDragOver={drag} onDragLeave={drag} onDrop={drag}>
      <header>
        <Person name={props.name} side="you" muted={inCall && (state.voice.muted || state.voice.deafened)} deafened={inCall && state.voice.deafened}
          note={state.connected ? '' : 'Connecting'} />
        <Line mode={state.phase === 'active' ? 'taut' : state.phase === 'idle' ? 'slack' : 'ringing'} levels={session.levels} />
        <Person name={them} side="them" muted={state.peer.muted} deafened={state.peer.deafened}
          note={state.online || !state.connected ? '' : session.theirName ? 'Offline' : 'Not joined yet'} />
        <Controls session={session} state={state} inCall={inCall} them={them}
          onScreen={() => (state.screen ? void session.stopScreen() : setOpen('screen'))} onSettings={() => setOpen('settings')} />
      </header>

      {state.phase === 'ringing' && (
        <Banner tone="call" text={`${them} is calling`}>
          <button className="main" autoFocus onClick={() => session.acceptCall()}>Answer</button>
          <button onClick={() => session.declineCall()}>Decline</button>
        </Banner>
      )}
      {state.notice && <Banner text={state.notice}><button className="quiet" onClick={() => session.notice(null)}>Dismiss</button></Banner>}
      {update.state === 'ready' && (
        <Banner text={`Version ${update.version} is ready.`}><button onClick={() => window.tincan.installUpdate()}>Restart to update</button></Banner>
      )}
      {update.state === 'download' && (
        <Banner text={`Version ${update.version} is out.`}><a href={update.url} target="_blank" rel="noreferrer">Open the download page</a></Banner>
      )}

      {showing && <Stage session={session} state={state} them={them} sharedVolume={settings.sharedVolume} onSharedVolume={(sharedVolume) => props.onSettings({ sharedVolume })} />}
      <section className="chat" aria-label={`Conversation with ${them}`}>
        <Messages session={session} state={state} name={props.name} them={them} />
        <Transfers session={session} state={state} them={them} />
        <Composer session={session} state={state} them={them} />
      </section>

      {open === 'screen' && (
        <ScreenPicker choice={settings.screen} hasSound={platform.screenSound} onClose={() => setOpen(null)}
          onShare={(id, screen) => { setOpen(null); props.onSettings({ screen }); void session.shareScreen(id, screen) }} />
      )}
      {open === 'settings' && (
        <SettingsPanel {...props} onClose={() => setOpen(null)}
          invite={async () => { const a = await window.tincan.loadAccount(); return a ? encodeInvite(a) : '' }} />
      )}
    </div>
  )
}

function Person({ name, side, muted, deafened, note }: { name: string; side: 'you' | 'them'; muted: boolean; deafened: boolean; note: string }) {
  return (
    <div className={`person ${side}`}>
      <strong title={name}>{name}</strong>
      {deafened ? <HeadphoneOff size={15} aria-label="Deafened" /> : muted ? <MicOff size={15} aria-label="Muted" /> : null}
      {note && <span className="note">{note}</span>}
    </div>
  )
}

function Banner({ text, tone, children }: { text: string; tone?: 'call'; children: ReactNode }) {
  return <div className="banner" data-tone={tone} role={tone ? 'alertdialog' : 'status'}><span>{text}</span>{children}</div>
}

function Controls({ session, state, inCall, them, onScreen, onSettings }: {
  session: Session; state: SessionState; inCall: boolean; them: string; onScreen(): void; onSettings(): void
}) {
  const { voice } = state
  const muted = voice.muted || voice.deafened
  return (
    <nav aria-label="Call">
      {inCall ? (
        <>
          <Control label={muted ? 'Unmute' : 'Mute'} off={muted} onClick={() => session.act({ a: 'toggle-mute' })}>{muted ? <MicOff /> : <Mic />}</Control>
          <Control label={voice.deafened ? 'Undeafen' : 'Deafen'} off={voice.deafened} onClick={() => session.act({ a: 'toggle-deafen' })}>
            {voice.deafened ? <HeadphoneOff /> : <Headphones />}
          </Control>
          <Control label={state.camera ? 'Turn camera off' : 'Turn camera on'} on={!!state.camera} onClick={() => void session.toggleCamera()}>
            <Video />
          </Control>
          <Control label={state.screen ? 'Stop sharing' : 'Share screen'} on={!!state.screen} onClick={onScreen}>
            <MonitorUp />
          </Control>
          <button className="leave" onClick={() => session.hangUp()}><PhoneOff size={18} />{state.phase === 'calling' ? 'Cancel' : 'Leave'}</button>
          <CallNote state={state} />
        </>
      ) : (
        <button className="main call" disabled={!state.online || state.phase === 'ringing'} onClick={() => session.startCall()}
          title={state.online ? undefined : `${them} is offline`}><Phone size={18} />Call</button>
      )}
      <Control label="Settings" onClick={onSettings}><Gear /></Control>
    </nav>
  )
}

function Control({ label, on, off, onClick, children }: { label: string; on?: boolean; off?: boolean; onClick(): void; children: ReactNode }) {
  return <button className="control" data-on={on} data-off={off} aria-label={label} title={label} onClick={onClick}>{children}</button>
}

function CallNote({ state }: { state: SessionState }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const text = { calling: 'Calling', connecting: 'Connecting', reconnecting: 'Reconnecting' }[state.phase as string]
  if (text) return <span className="note">{text}</span>
  const seconds = Math.max(0, Math.floor((now - (state.startedAt ?? now)) / 1000))
  const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  const clock = (time[0] ? time : time.slice(1)).map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':')
  const talk = state.voice.pushToTalk && !state.voice.held && !state.voice.muted && !state.voice.deafened
  return (
    <span className="note" title={state.stats ? `${state.stats.relayed ? 'Relayed' : 'Direct'} connection${state.stats.ping === null ? '' : `, ${state.stats.ping} ms`}` : undefined}>
      {clock}{talk && ', hold your key to talk'}
    </span>
  )
}
