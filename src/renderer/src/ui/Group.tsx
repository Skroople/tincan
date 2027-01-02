import { MonitorUp, Phone, PhoneOff, Settings as Gear, Video } from 'lucide-react'
import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PlatformInfo, ScreenChoice, Settings, UpdateState } from '../../../../shared/app'
import type { GroupSession, GroupState } from '../lib/group/session'
import type { Received } from '../lib/group/video'
import { screenMbps } from '../lib/call'
import { ChatPane } from './ChatPane'
import { Clock, Control, VoiceControls } from './Controls'
import { morph } from './motion'
import { People, Person, Stage, colours } from './Room'
import { ScreenPicker } from './ScreenPicker'

/** What the person should know about the connection, or nothing when all is well. */
function explain({ phase, roster }: GroupState) {
  switch (phase) {
    case 'hosting': return 'You are hosting'
    case 'joined': return ''
    case 'offline': case 'looking': return 'Connecting'
    case 'nobody': return roster ? 'Nobody is hosting' : 'Waiting for the person who started this group. You join as soon as Tincan is open there.'
    case 'unreachable': return 'This network cannot connect to the host directly. Try another network, or let someone else host.'
    case 'removed': return 'You were removed from this group. Your messages stay on this computer.'
    case 'full': return 'This group already has 6 people.'
    case 'version': return 'Update Tincan to connect to this group.'
    case 'stranger': return 'This code no longer works. Ask for a new one.'
    case 'off': return 'Groups are switched off right now. Your messages are safe on this computer.'
  }
}

/** Who is in a call, for someone outside it. */
function inCallText(names: string[]) {
  const [one, two] = names, more = names.length - 2
  return names.length === 1 ? `${one} is in a call` : more < 1 ? `${one} and ${two} are in a call` : `${one}, ${two} and ${more} more are in a call`
}

export function Group({ session, settings, platform, menu, update, onSettings, onOpenSettings, onLeave }: {
  session: GroupSession; settings: Settings; platform: PlatformInfo; menu: ReactNode; update: UpdateState
  onSettings(part: Partial<Settings>): void; onOpenSettings(): void; onLeave(): Promise<void>
}) {
  const state = useSyncExternalStore(session.subscribe, () => session.state)
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  const { me, roster, phase, host, online } = state
  const members = roster && !roster.removed.includes(me) ? roster.members : [me]
  const { phase: calling, people, possible, voice, joinedAt, video, cameras, screen } = state.call
  const inCall = calling !== 'idle'
  const theirs = screen && screen.by !== me ? screen : null, sharing = screen?.by === me
  const wanted = !inCall ? 'chat' : theirs ? 'screen' : 'call'
  const [layout, setLayout] = useState(wanted)
  useLayoutEffect(() => { if (wanted !== layout) morph(() => setLayout(wanted)) }, [wanted])
  // A host that knows calls says so at once. One that stays silent has an older Tincan.
  const [oldHost, setOldHost] = useState(false)
  useEffect(() => {
    setOldHost(false)
    if (phase !== 'joined' || possible) return
    const timer = setTimeout(() => setOldHost(true), 3000)
    return () => clearTimeout(timer)
  }, [phase, possible])

  const inTheCall = (id: string) => (id === me ? inCall : people.some((p) => p.id === id))
  const waitingForKey = inCall && voice.pushToTalk && !voice.held && !voice.muted && !voice.deafened
  const note = (id: string) => {
    if (id === me && waitingForKey) return `Hold ${settings.hotkeys.talk?.label ?? 'your key'} to talk`
    if (id === me) return id === host ? 'You, host' : 'You'
    if (!online.includes(id) && !inTheCall(id)) return 'Offline'
    if (inCall && !inTheCall(id)) return id === host ? 'Host, not in call' : 'Not in call'
    if (!inCall && inTheCall(id)) return id === host ? 'Host, in call' : 'In call'
    return id === host ? 'Host' : inCall ? '' : 'Online'
  }
  const person = (id: string) => {
    const state = id === me ? { muted: voice.muted || voice.deafened, deafened: voice.deafened } : people.find((p) => p.id === id)
    return (
      <Person key={id} id={id} name={session.nameOf(id)} hue={session.hueOf(id)} note={note(id)} away={inCall ? !inTheCall(id) : id !== me && !online.includes(id)}
        level={inCall && inTheCall(id) ? session.level : undefined} muted={inTheCall(id) && state?.muted} deafened={inTheCall(id) && state?.deafened}
        you={id === me} camera={cameras[id]} sharing={inCall && screen?.by === id} />
    )
  }
  const noVideo = video === 'none' ? 'Cameras work after the host updates Tincan' : null
  /** Everyone but the host gets the screen over the host's internet. */
  const cost = (choice: ScreenChoice) => {
    const viewers = people.filter((p) => p.id !== me && p.id !== host).length
    return viewers ? `This uses about ${Math.round(screenMbps(choice) * viewers)} Mbps of ${host === me ? 'your' : `${session.nameOf(host!)}'s`} upload.` : null
  }
  const text = explain(state)
  const status = (
    <>
      <p role="status">{people.length ? inCallText(people.map((p) => session.nameOf(p.id))) : oldHost ? 'Calls work after the host updates Tincan.' : text}</p>
      {phase === 'nobody' && roster && <button disabled={busy} onClick={async () => { setBusy(true); await session.host(); setBusy(false) }}>Host on this PC</button>}
      {(phase === 'removed' || phase === 'stranger' || phase === 'full') && <button onClick={onLeave}>Leave group</button>}
    </>
  )
  return (
    <div className="app" data-layout={layout} style={colours(session.hueOf(me), session.hueOf(me))}>
      <section className="room" aria-label="Members">
        {layout === 'screen' && theirs && (
          <SharedScreen session={session} stream={theirs.stream} name={session.nameOf(theirs.by)} volume={settings.sharedVolume} onVolume={(sharedVolume) => onSettings({ sharedVolume })} />
        )}
        <People many={members.length > 2}>
          {(layout === 'screen' ? members.filter(inTheCall) : members).map(person)}
        </People>
        <nav className="controls hosting" aria-label="Call controls">
          {inCall ? (
            <>
              <VoiceControls voice={voice} act={(action) => session.act(action)} />
              <Control label={noVideo ?? (cameras[me] ? 'Turn camera off' : 'Turn camera on')} on={!!cameras[me]} disabled={!!noVideo} onClick={() => void session.toggleCamera()}><Video /></Control>
              <Control label={noVideo ?? (theirs ? `${session.nameOf(theirs.by)} is sharing` : sharing ? 'Stop sharing' : 'Share screen')} on={sharing}
                disabled={!!noVideo || !!theirs} onClick={() => (sharing ? session.call.setScreen(null) : setPicking(true))}><MonitorUp /></Control>
              <button className="leave" onClick={() => session.call.leave()}><PhoneOff size={18} />Leave</button>
              {calling === 'in' ? <Clock since={joinedAt} /> : <span className="note" role="status">{calling === 'joining' ? 'Connecting' : 'Reconnecting'}</span>}
            </>
          ) : (
            <>
              {/* Without a list there is no chat yet, so the chat's place says what is going on. */}
              {roster && status}
              {roster && possible && members.length > 1 && (
                <button className="main call" disabled={online.length < 2 && !people.length} title={online.length < 2 ? 'Nobody else is online' : undefined}
                  onClick={() => void session.call.join()}><Phone size={18} />{people.length ? 'Join call' : 'Start call'}</button>
              )}
            </>
          )}
          <Control label="Settings" onClick={onOpenSettings}><Gear /></Control>
        </nav>
      </section>
      {roster ? <ChatPane chat={session} state={state} menu={menu} update={update} closed={phase === 'removed'} />
        : <section className="chat">{menu}<div className="lobby">{status}</div></section>}
      {picking && inCall && (
        <ScreenPicker choice={settings.screen} hasSound={platform.screenSound} cost={cost} onClose={() => setPicking(false)}
          onShare={(id, screen) => { setPicking(false); onSettings({ screen }); void session.shareScreen(id, screen) }} />
      )}
    </div>
  )
}

/** Measures on its own, so that only this part is drawn again. */
function SharedScreen({ session, ...stage }: { session: GroupSession; stream: MediaStream; name: string; volume: number; onVolume(volume: number): void }) {
  const [size, setSize] = useState<Received | null>(null)
  useEffect(() => {
    const look = () => void session.call.measure().then(setSize, () => {})
    look()
    const timer = setInterval(look, 2000)
    return () => clearInterval(timer)
  }, [session, stage.stream])
  return <Stage {...stage} size={size} />
}
