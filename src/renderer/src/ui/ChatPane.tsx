import { SearchIcon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { UpdateState } from '../../../../shared/app'
import type { ChatSource, Message } from '../lib/chat'
import { Composer } from './Composer'
import { Messages } from './Messages'
import { Search } from './Search'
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
  const [searching, setSearching] = useState(false)
  const [reply, setReply] = useState<Message | null>(null)
  /** The message to go to. A new object each time, so that the same one can be shown again. */
  const [target, setTarget] = useState<{ id: string } | null>(null)
  const writer = state.typing.map((id) => chat.nameOf(id))

  useEffect(() => { setSearching(false); setReply(null); setTarget(null) }, [chat])
  useEffect(() => {
    const find = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'f' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || document.querySelector('dialog[open]')) return
      e.preventDefault()
      setSearching(true)
    }
    window.addEventListener('keydown', find)
    return () => window.removeEventListener('keydown', find)
  }, [])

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
      {searching && <Search chat={chat} onClose={() => setSearching(false)} onShow={(id) => { setSearching(false); setTarget({ id }) }} />}
      <div className="chat-body" inert={searching}>
        <div className="chat-bar">
          {menu}
          <button className="control" aria-label="Search" title="Search (Ctrl+F)" onClick={() => setSearching(true)}><SearchIcon /></button>
        </div>
        {state.notice && <Banner text={state.notice}><button className="quiet" onClick={() => chat.notice(null)}>Dismiss</button></Banner>}
        {update.state === 'ready' && (
          <Banner text={`Version ${update.version} is ready.`}><button onClick={() => window.tincan.installUpdate()}>Restart to update</button></Banner>
        )}
        {update.state === 'download' && (
          <Banner text={`Version ${update.version} is out.`}><a href={update.url} target="_blank" rel="noreferrer">Open the download page</a></Banner>
        )}
        <Messages key={chat.id} chat={chat} state={state} target={target} onShow={(id) => setTarget({ id })} onReply={closed ? undefined : setReply} />
        <Uploads chat={chat} uploads={state.uploads} />
        {children}
        <p className="typing note" role="status">
          {writer.length > 2 ? 'Several people are typing' : writer.length ? `${writer.join(' and ')} ${writer.length > 1 ? 'are' : 'is'} typing` : ''}
        </p>
        {!closed && <Composer key={`write-${chat.id}`} chat={chat} to={chat.name} reply={reply} onReplied={() => setReply(null)} />}
        {dropping && <div className="drop">Drop to send to {chat.name}</div>}
      </div>
    </section>
  )
}

function Banner({ text, children }: { text: string; children: ReactNode }) {
  return <div className="banner" role="status"><span>{text}</span>{children}</div>
}
