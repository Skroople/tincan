import { useEffect, useState, type ReactNode } from 'react'
import type { UpdateState } from '../../../../shared/app'
import type { ChatSource } from '../lib/chat'
import { Composer } from './Composer'
import { Messages } from './Messages'
import { Uploads } from './Transfers'

/** The chat side of the window, the same for two people and for groups. */
export function ChatPane({ chat, state, menu, update, closed, children }: {
  chat: ChatSource; state: ChatSource['state']; menu: ReactNode; update: UpdateState
  /** Nothing can be written. */
  closed?: boolean
  /** Above the text box. */
  children?: ReactNode
}) {
  const [dropping, setDropping] = useState(false)

  useEffect(() => {
    const look = () => { if (document.hasFocus()) chat.seen() }
    look()
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [chat, state.chat.messages])

  useEffect(() => {
    if (closed) return
    const drag = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      setDropping(e.type === 'dragover')
      if (e.type === 'drop') for (const file of e.dataTransfer.files) void chat.sendFile(file)
    }
    const kinds = ['dragover', 'dragleave', 'drop'] as const
    for (const kind of kinds) window.addEventListener(kind, drag)
    return () => { for (const kind of kinds) window.removeEventListener(kind, drag) }
  }, [chat, closed])

  return (
    <section className="chat" aria-label={`Conversation with ${chat.name}`}>
      {menu}
      {state.notice && <Banner text={state.notice}><button className="quiet" onClick={() => chat.notice(null)}>Dismiss</button></Banner>}
      {update.state === 'ready' && (
        <Banner text={`Version ${update.version} is ready.`}><button onClick={() => window.tincan.installUpdate()}>Restart to update</button></Banner>
      )}
      {update.state === 'download' && (
        <Banner text={`Version ${update.version} is out.`}><a href={update.url} target="_blank" rel="noreferrer">Open the download page</a></Banner>
      )}
      <Messages key={chat.id} chat={chat} state={state} />
      <Uploads chat={chat} uploads={state.uploads} />
      {children}
      {!closed && <Composer key={`write-${chat.id}`} chat={chat} to={chat.name} />}
      {dropping && <div className="drop">Drop to send to {chat.name}</div>}
    </section>
  )
}

function Banner({ text, children }: { text: string; children: ReactNode }) {
  return <div className="banner" role="status"><span>{text}</span>{children}</div>
}
