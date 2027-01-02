import { Settings as Gear } from 'lucide-react'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import type { UpdateState } from '../../../../shared/app'
import type { GroupSession, GroupState } from '../lib/group/session'
import { ChatPane } from './ChatPane'
import { People, Person, colours } from './Room'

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

export function Group({ session, menu, update, onSettings, onLeave }: {
  session: GroupSession; menu: ReactNode; update: UpdateState; onSettings(): void; onLeave(): Promise<void>
}) {
  const state = useSyncExternalStore(session.subscribe, () => session.state)
  const [busy, setBusy] = useState(false)
  const { me, roster, phase, host, online } = state
  const members = roster && !roster.removed.includes(me) ? roster.members : [me]
  const note = (id: string) => {
    if (id === me) return id === host ? 'You, host' : 'You'
    return id === host ? 'Host' : online.includes(id) ? 'Online' : 'Offline'
  }
  const text = explain(state)
  const status = (
    <>
      <p role="status">{text}</p>
      {phase === 'nobody' && roster && <button disabled={busy} onClick={async () => { setBusy(true); await session.host(); setBusy(false) }}>Host on this PC</button>}
      {(phase === 'removed' || phase === 'stranger' || phase === 'full') && <button onClick={onLeave}>Leave group</button>}
    </>
  )
  return (
    <div className="app" data-layout="chat" style={colours(session.hueOf(me), session.hueOf(me))}>
      <section className="room" aria-label="Members">
        <People many={members.length > 2}>
          {members.map((id) => (
            <Person key={id} name={session.nameOf(id)} note={note(id)} away={id !== me && !online.includes(id)} />
          ))}
        </People>
        <div className="controls hosting">
          {/* Without a list there is no chat yet, so the chat's place says what is going on. */}
          {roster && status}
          {state.call.phase !== 'idle' ? <button aria-label="Leave" onClick={() => session.call.leave()}>Leave</button>
            : state.call.possible && members.length > 1 && <button onClick={() => void session.call.join()}>{state.call.people.length ? 'Join call' : 'Start call'}</button>}
          <button className="control" aria-label="Settings" title="Settings" onClick={onSettings}><Gear /></button>
        </div>
      </section>
      {roster ? <ChatPane chat={session} state={state} menu={menu} update={update} closed={phase === 'removed'} />
        : <section className="chat">{menu}<div className="lobby">{status}</div></section>}
    </div>
  )
}
