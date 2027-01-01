import { Headphones, HeadphoneOff, Mic, MicOff, MonitorUp, Phone, PhoneOff, Settings as Gear, Video, Volume2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PlatformInfo, Settings, UpdateState } from '../../../../shared/app'
import type { Session, SessionState } from '../lib/session'
import { ChatPane } from './ChatPane'
import { morph } from './motion'
import { People, Person, Picture, colours } from './Room'
import { ScreenPicker } from './ScreenPicker'
import { Frame } from './Start'
import { Transfers } from './Transfers'

interface Props {
  session: Session; settings: Settings; platform: PlatformInfo; menu: ReactNode; update: UpdateState
  onSettings(part: Partial<Settings>): void; onOpenSettings(): void; onLeave(): Promise<void>
}

export function Conversation(props: Props) {
  const { session, settings, platform } = props
  const state = useSyncExternalStore(session.subscribe, () => session.state)
  const [picking, setPicking] = useState(false)
  const them = session.theirName ?? 'Them'
  const inCall = state.phase !== 'idle' && state.phase !== 'ringing'
  const wanted = !inCall ? 'chat' : state.peer.screen ? 'screen' : 'call'
  const [layout, setLayout] = useState(wanted)

  useLayoutEffect(() => { if (wanted !== layout) morph(() => setLayout(wanted)) }, [wanted])
  if (state.replaced) {
    return (
      <Frame you={settings.name} youHue={session.myHue} them={them} themHue={session.theirHue}>
        {props.menu}
        <h1>Open on another device</h1>
        <p>You joined this conversation again somewhere else, so this device was signed out.</p>
        <div className="row"><button className="main" onClick={props.onLeave}>Use an invite code here</button></div>
      </Frame>
    )
  }

  const { voice, peer, stats } = state
  const waitingForKey = inCall && voice.pushToTalk && !voice.held && !voice.muted && !voice.deafened
  const yourNote = !state.connected ? 'Connecting' : waitingForKey ? `Hold ${settings.hotkeys.talk?.label ?? 'your key'} to talk` : inCall ? '' : 'You'
  const theirNote = { ringing: 'Calling you', calling: 'Calling', connecting: 'Connecting', reconnecting: 'Reconnecting' }[state.phase as string]
    ?? (inCall || !state.connected ? '' : state.online ? 'Online' : session.theirName ? 'Offline' : 'Not joined yet')

  return (
    <div className="app" data-layout={layout} style={colours(session.myHue, session.theirHue)}>
      <section className="room" aria-label="Call">
        {layout === 'screen' && peer.screen && (
          <div className="tile stage">
            <Picture stream={session.remote.screen} whole />
            <div className="caption">{them}'s screen <span className="note">{stats?.width ? `${stats.width} × ${stats.height}, ${stats.fps} fps` : 'Loading'}</span></div>
            <label className="shared-volume over"><Volume2 size={18} aria-hidden="true" /><span className="hidden">Volume of shared sound</span>
              <input type="range" min={0} max={4} step={0.05} value={settings.sharedVolume} title={`Shared sound ${Math.round(settings.sharedVolume * 100)}%`}
                onChange={(e) => props.onSettings({ sharedVolume: Number(e.target.value) })} />
            </label>
          </div>
        )}
        <People levels={inCall ? session.levels : undefined} ringing={state.phase === 'ringing' || state.phase === 'calling'}>
          <Person side="you" name={settings.name} note={yourNote} camera={state.camera} sharing={!!state.screen}
            muted={inCall && (voice.muted || voice.deafened)} deafened={inCall && voice.deafened} />
          <Person side="them" name={them} note={theirNote} camera={inCall && peer.camera ? session.remote.camera : null} sharing={inCall && peer.screen}
            muted={peer.muted} deafened={peer.deafened} />
        </People>
        {state.phase === 'ringing' ? (
          <div className="controls" role="alertdialog" aria-label={`${them} is calling`}>
            <button className="main answer" autoFocus onClick={() => session.acceptCall()}><Phone size={18} />Answer</button>
            <button onClick={() => session.declineCall()}>Decline</button>
          </div>
        ) : (
          <Controls session={session} state={state} inCall={inCall} them={them}
            onScreen={() => (state.screen ? void session.stopScreen() : setPicking(true))} onSettings={props.onOpenSettings} />
        )}
      </section>

      <ChatPane chat={session} state={state} menu={props.menu} update={props.update}>
        <Transfers session={session} transfers={state.transfers} them={them} />
      </ChatPane>

      {picking && (
        <ScreenPicker choice={settings.screen} hasSound={platform.screenSound} onClose={() => setPicking(false)}
          onShare={(id, screen) => { setPicking(false); props.onSettings({ screen }); void session.shareScreen(id, screen) }} />
      )}
    </div>
  )
}

function Controls({ session, state, inCall, them, onScreen, onSettings }: {
  session: Session; state: SessionState; inCall: boolean; them: string; onScreen(): void; onSettings(): void
}) {
  const { voice } = state
  const muted = voice.muted || voice.deafened
  return (
    <nav className="controls" aria-label="Call controls">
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
  if (state.phase !== 'active') return null
  const seconds = Math.max(0, Math.floor((now - (state.startedAt ?? now)) / 1000))
  const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  const clock = (time[0] ? time : time.slice(1)).map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':')
  return (
    <span className="note" title={state.stats ? `${state.stats.relayed ? 'Relayed' : 'Direct'} connection${state.stats.ping === null ? '' : `, ${state.stats.ping} ms`}` : undefined}>
      {clock}
    </span>
  )
}
