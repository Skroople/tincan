import type { ChatSource, Upload } from '../lib/chat'
import type { Transfer } from '../lib/files'
import type { Session } from '../lib/session'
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

/** Files being copied to where the chat keeps them. */
export function Uploads({ chat, uploads }: { chat: ChatSource; uploads: Upload[] }) {
  if (!uploads.length) return null
  return (
    <ul className="transfers" aria-label="Files being sent">
      {uploads.map((u) => (
        <li key={u.id}>
          <span className="file-name">{u.name}</span>
          <span className="note">{u.error ?? `Uploading, ${Math.round(u.done * 100)}%`}</span>
          {u.error ? <button className="quiet" onClick={() => chat.dismissUpload(u.id)}>Dismiss</button> : <progress value={u.done} />}
        </li>
      ))}
    </ul>
  )
}

/** Large files of a two-person chat, which go straight to the other computer. */
export function Transfers({ session, transfers, them }: { session: Session; transfers: Transfer[]; them: string }) {
  if (!transfers.length) return null
  return (
    <ul className="transfers" aria-label="File transfers">
      {transfers.map((t) => (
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
