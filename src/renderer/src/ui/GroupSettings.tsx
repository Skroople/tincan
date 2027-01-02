import { useEffect, useState, useSyncExternalStore } from 'react'
import { encodeGroupCode } from '../lib/group/identity'
import type { GroupSession } from '../lib/group/session'
import { CopyCode } from './CopyCode'
import { Dialog } from './Dialog'
import { fileSize } from './Messages'
import { Choice } from './ScreenPicker'

const LIMITS: [number, string][] = [[0, 'No limit'], [10, '10'], [20, '20'], [50, '50'], [100, '100']]

export function GroupSettings({ session, limit, onLimit, onLeave, onClose }: {
  session: GroupSession; limit: number; onLimit(mbps: number): void; onLeave(): Promise<void>; onClose(): void
}) {
  const { me, roster, phase, autoHost, limited } = useSyncExternalStore(session.subscribe, () => session.state)
  const [removing, setRemoving] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [stopping, setStopping] = useState(false)
  const { carrying } = session.call
  const [code, setCode] = useState('')
  const [space, setSpace] = useState<{ used: number; limit: number } | null>(null)
  const creator = session.record.code.creator === me
  const { secret } = session.record.code

  useEffect(() => { void window.tincan.groups.space().then(setSpace) }, [])
  useEffect(() => { void encodeGroupCode(session.record.code).then(setCode) }, [secret])

  return (
    <Dialog title={session.name} className="group-settings" onClose={onClose}>
      {roster && phase !== 'removed' && (
        <section>
          <h2>Members</h2>
          <ul className="members">
            {roster.members.map((id) => (
              <li key={id}>
                {removing === id ? (
                  <>
                    <p>Remove {session.nameOf(id)}? The invite code changes.</p>
                    <button className="leave" onClick={async () => {
                      await session.remove(id).catch(() => session.notice(`${session.nameOf(id)} could not be removed.`))
                      setRemoving(null)
                    }}>Remove</button>
                    <button className="quiet" onClick={() => setRemoving(null)}>Cancel</button>
                  </>
                ) : (
                  <>
                    <span title={session.nameOf(id)}>{session.nameOf(id)}</span>
                    {creator && id !== me && <button className="quiet" aria-label={`Remove ${session.nameOf(id)}`} onClick={() => setRemoving(id)}>Remove</button>}
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {creator && code && (
        <section>
          <h2>Invite code</h2>
          <p>People can join with it while you are hosting.</p>
          <CopyCode code={code} />
        </section>
      )}
      {phase === 'hosting' && (
        <section>
          <Choice label="Most upload for video, in Mbps" value={limit} options={LIMITS} onChange={onLimit} />
          <p>{limited ? 'Your limit is lowering the picture quality.' : 'Video from the others goes through this computer.'}</p>
        </section>
      )}
      <section>
        {creator && (
          <label className="check"><input type="checkbox" checked={autoHost} onChange={(e) => void session.setAutoHost(e.target.checked)} />Host when Tincan opens on this computer</label>
        )}
        {phase === 'hosting' && (stopping && carrying ? (
          <div className="row">
            <p>This ends the call for {carrying === 1 ? '1 person' : `${carrying} people`}.</p>
            <button className="leave" onClick={() => session.stopHosting()}>Stop hosting</button>
            <button className="quiet" onClick={() => setStopping(false)}>Cancel</button>
          </div>
        ) : <button onClick={() => (carrying ? setStopping(true) : session.stopHosting())}>Stop hosting</button>)}
        {space && <p>Space for group files: {fileSize(space.used)} of {fileSize(space.limit)} used</p>}
        {leaving ? (
          <div className="row">
            <p>Leave {session.name}? Its messages and files are deleted from this computer.{creator && ' Nobody can be added or removed after that.'}</p>
            <button className="leave" onClick={onLeave}>Leave group</button>
            <button className="quiet" onClick={() => setLeaving(false)}>Cancel</button>
          </div>
        ) : <button className="quiet" onClick={() => setLeaving(true)}>Leave group</button>}
      </section>
    </Dialog>
  )
}
