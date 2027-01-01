import { ArrowDownToLine, FileIcon, Pencil, SmilePlus } from 'lucide-react'
import { type SyntheticEvent, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { reactionList, type Message, type SavedFile } from '../lib/chat'
import { isPicture } from '../lib/files'
import type { Session, SessionState } from '../lib/session'

const GROUP_MS = 5 * 60 * 1000
const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👀']
const MORE = [...'😀😅😊😍😎🤔😴😭😡🤯🥳🤝🙏👏💪👋👌🤞💀🤡💯✅❌⭐💙💛🍕☕🎮🎵🚀🐐']
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

export function fileSize(bytes: number) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
  const step = bytes < 1 ? 0 : Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10))
  const value = bytes / 1024 ** step
  return `${step && value < 10 ? value.toFixed(1) : Math.round(value)} ${units[step]}`
}

export function Messages({ session, state, name, them }: { session: Session; state: SessionState; name: string; them: string }) {
  const { messages, hasOlder } = state.chat
  const list = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const height = useRef(0)
  const first = useRef<{ id: string; height: number } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [openedAt] = useState(Date.now)

  // Stay at the newest message, and keep the place when older ones load above.
  useLayoutEffect(() => {
    const box = list.current!
    if (atEnd.current) box.scrollTop = box.scrollHeight
    else if (first.current && first.current.id !== messages[0]?.id) box.scrollTop += box.scrollHeight - first.current.height
    first.current = messages[0] ? { id: messages[0].id, height: box.scrollHeight } : null
  }, [messages])
  useEffect(() => {
    const box = list.current!
    const resized = new ResizeObserver(() => {
      height.current = box.clientHeight
      if (atEnd.current) box.scrollTop = box.scrollHeight
    })
    resized.observe(box)
    resized.observe(box.firstElementChild!)
    return () => resized.disconnect()
  }, [])
  useEffect(() => {
    const editLast = () => {
      const last = session.state.chat.messages.findLast((m) => m.author === session.state.me && m.text)
      if (last) setEditing(last.id)
    }
    window.addEventListener('edit-last', editLast)
    return () => window.removeEventListener('edit-last', editLast)
  }, [session])

  return (
    <div className="messages" ref={list} tabIndex={0} role="log" aria-label="Messages" onScroll={(e) => {
      const box = e.currentTarget
      // Opening the video shrinks the list and also scrolls it. Only a scroll by the person counts.
      if (box.clientHeight !== height.current) return
      atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40
    }}>
      <div className="column">
        {hasOlder && <button className="quiet older" onClick={() => session.older()}>Show older messages</button>}
        {state.loaded && !messages.length && (
          <p className="empty">Nothing said yet. {session.theirName ? `Write to ${them} below.` : 'Send the invite code from Settings, then write something for them to find.'}</p>
        )}
        {messages.map((m, i) => {
          const before = messages[i - 1]
          const newDay = !before || day(before.at) !== day(m.at)
          const lead = newDay || before.author !== m.author || m.at - before.at > GROUP_MS
          return (
            <Fragment key={m.id}>
              {newDay && <h2 className="day">{day(m.at)}</h2>}
              <MessageRow session={session} state={state} message={m} lead={lead} fresh={m.at > openedAt} author={m.author === state.me ? name : them}
                editing={editing === m.id} onEdit={(on) => {
                  setEditing(on ? m.id : null)
                  if (!on) document.querySelector<HTMLElement>('.composer textarea')?.focus()
                }} />
            </Fragment>
          )
        })}
      </div>
    </div>
  )
}

function MessageRow({ session, state, message: m, lead, fresh, author, editing, onEdit }: {
  session: Session; state: SessionState; message: Message; lead: boolean; fresh: boolean; author: string; editing: boolean; onEdit(on: boolean): void
}) {
  const [picking, setPicking] = useState(false)
  const mine = m.author === state.me
  const reactions = reactionList(state.chat, m.id, state.me)
  const react = (emoji: string) => { setPicking(false); void session.react(m, emoji) }

  return (
    <article className="message" data-lead={lead} data-fresh={fresh} data-state={m.state} onKeyDown={(e) => { if (e.key === 'Escape') setPicking(false) }}>
      {lead && <div className="byline"><strong className={mine ? 'you' : 'them'}>{author}</strong><time>{clock(m.at)}</time></div>}
      {m.unreadable ? <p className="problem">This message could not be decrypted.</p>
        : editing ? <EditBox message={m} onDone={(text) => { onEdit(false); if (text && text !== m.text) void session.edit(m, text) }} />
          : m.text && <p className="text"><Linked text={m.text} />{m.edited && <span className="note"> edited</span>}</p>}
      {m.file && <Attachment session={session} file={m.file} />}
      {m.state === 'waiting' && !state.connected && <p className="note">Sends when you are back online</p>}
      {m.state === 'failed' && <p className="problem">Not sent. <button className="link" onClick={() => void session.retrySend(m)}>Try again</button></p>}
      {reactions.length > 0 && (
        <div className="reactions">
          {reactions.map((r) => (
            <button key={r.emoji} data-mine={r.mine} aria-pressed={r.mine} aria-label={`${r.emoji} ${r.count}`} onClick={() => react(r.emoji)}>
              {r.emoji}{r.count > 1 && <span>{r.count}</span>}
            </button>
          ))}
        </div>
      )}
      {m.state === 'sent' && !editing && (
        <div className="actions" data-open={picking}>
          <button aria-label="React" title="React" aria-expanded={picking} onClick={() => setPicking(!picking)}><SmilePlus size={17} /></button>
          {mine && m.text && <button aria-label="Edit" title="Edit" onClick={() => onEdit(true)}><Pencil size={16} /></button>}
          {picking && (
            <div className="picker" role="group" aria-label="Choose a reaction">
              {[...QUICK, ...MORE].map((emoji) => <button key={emoji} onClick={() => react(emoji)}>{emoji}</button>)}
            </div>
          )}
        </div>
      )}
    </article>
  )
}

function EditBox({ message, onDone }: { message: Message; onDone(text: string | null): void }) {
  const [text, setText] = useState(message.text)
  return (
    <div className="edit">
      <textarea value={text} autoFocus aria-label="Edit message" rows={Math.min(8, text.split('\n').length)} onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.target.setSelectionRange(text.length, text.length)} onKeyDown={(e) => {
          if (e.key === 'Escape') onDone(null)
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onDone(text.trim()) }
        }} />
      <div className="row"><button className="main" onClick={() => onDone(text.trim())}>Save</button><button className="quiet" onClick={() => onDone(null)}>Cancel</button></div>
    </div>
  )
}

function Linked({ text }: { text: string }) {
  return text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])/g).map((part, i) =>
    i % 2 ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part)
}

function save(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}

/** An SVG without a size of its own would be drawn 0 wide. */
const giveWidth = (e: SyntheticEvent<HTMLImageElement>) => { e.currentTarget.width ||= e.currentTarget.naturalWidth }

function Attachment({ session, file }: { session: Session; file: SavedFile }) {
  const [url, setUrl] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const full = useRef<HTMLDialogElement>(null)
  const [broken, setBroken] = useState(false)
  const picture = isPicture(file) && !broken

  useEffect(() => {
    if (!picture) return
    let made = ''
    let gone = false
    session.openFile(file).then((blob) => { if (!gone) setUrl((made = URL.createObjectURL(blob))) }, (e: Error) => setProblem(e.message))
    return () => { gone = true; if (made) URL.revokeObjectURL(made) }
  }, [file.id])

  const download = async () => {
    setBusy(true)
    await session.openFile(file).then((blob) => save(blob, file.name), (e: Error) => setProblem(e.message))
    setBusy(false)
  }
  if (picture && url) {
    return (
      <>
        <button className="picture" aria-label={`Open ${file.name}`} onClick={() => full.current!.showModal()}><img src={url} alt={file.name} onLoad={giveWidth} onError={() => setBroken(true)} /></button>
        <dialog ref={full} className="full" aria-label={file.name} onClick={() => full.current!.close()}>
          <img src={url} alt={file.name} />
          <button onClick={(e) => { e.stopPropagation(); void download() }}><ArrowDownToLine size={17} />Save</button>
        </dialog>
      </>
    )
  }
  if (picture && !problem) return <div className="picture-loading" role="status">Loading picture</div>
  return (
    <div className="file">
      <FileIcon size={20} aria-hidden="true" />
      <span className="file-name">{file.name}</span>
      <span className="note">{problem || fileSize(file.size)}</span>
      {!problem && !picture && <button disabled={busy} onClick={download}><ArrowDownToLine size={17} />{busy ? 'Loading' : 'Save'}</button>}
    </div>
  )
}
