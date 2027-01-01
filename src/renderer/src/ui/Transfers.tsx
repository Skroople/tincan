import type { Transfer } from '../lib/files'
import type { Session, SessionState } from '../lib/session'
import { fileSize } from './Messages'

function describe(t: Transfer, them: string) {
  switch (t.state) {
    case 'offered': return t.outgoing ? `Waiting for ${them} to accept` : fileSize(t.size)
    case 'moving': return `${fileSize(t.done)} of ${fileSize(t.size)}`
    case 'finished': return t.outgoing ? 'Sent' : 'Saved'
    case 'stopped': return 'Stopped'
    case 'failed': return 'Failed. Your networks may block a direct connection, or the disk is full.'
  }
}

export function Transfers({ session, state, them }: { session: Session; state: SessionState; them: string }) {
  if (!state.uploads.length && !state.transfers.length) return null
  return (
    <ul className="transfers" aria-label="File transfers">
      {state.uploads.map((u) => (
        <li key={u.id}>
          <span className="file-name">{u.name}</span>
          <span className="note">{u.error ?? `Uploading, ${Math.round(u.done * 100)}%`}</span>
          {u.error ? <button className="quiet" onClick={() => session.dismissUpload(u.id)}>Dismiss</button> : <progress value={u.done} />}
        </li>
      ))}
      {state.transfers.map((t) => (
        <li key={t.id}>
          <span className="file-name">{t.name}</span>
          <span className="note">{describe(t, them)}</span>
          {t.state === 'moving' && <progress value={t.done} max={t.size} />}
          {t.state === 'offered' && !t.outgoing && <button className="main" onClick={() => session.acceptTransfer(t.id)}>Save</button>}
          <button className="quiet" onClick={() => session.closeTransfer(t.id)}>
            {t.state === 'moving' ? 'Stop' : t.state === 'offered' ? (t.outgoing ? 'Cancel' : 'Decline') : 'Dismiss'}
          </button>
        </li>
      ))}
    </ul>
  )
}
