import { ArrowDownToLine, FileIcon, Pencil, Reply, SmilePlus, Trash2 } from 'lucide-react'
import { type CSSProperties, type SyntheticEvent, Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { reactionList, type ChatSource, type Message } from '../lib/chat'
import { isPicture } from '../lib/files'
import { nameParts } from '../lib/words'

const GROUP_MS = 5 * 60 * 1000
const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👀']
const MORE = [...'😀😅😊😍😎🤔😴😭😡🤯🥳🤝🙏👏💪👋👌🤞💀🤡💯✅❌⭐💙💛🍕☕🎮🎵🚀🐐']
// Made once, because making one takes longer than drawing a message.
const { format: day } = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
const { format: clock } = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })

export function fileSize(bytes: number) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
  const step = bytes < 1 ? 0 : Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10))
  const value = bytes / 1024 ** step
  return `${step && value < 10 ? value.toFixed(1) : Math.round(value)} ${units[step]}`
}

/** `state` is the chat's state at this moment. It is separate so that React sees it change. */
export function Messages({ chat, state, target, onShow, onReply }: {
  chat: ChatSource; state: ChatSource['state']
  /** The message to go to. */
  target: { id: string } | null
  onShow(id: string): void; onReply?(message: Message): void
}) {
  const { hasOlder } = state.chat
  const messages = useMemo(() => state.chat.messages.filter((m) => !m.deleted), [state.chat.messages])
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
  const goal = useRef(target)
  useEffect(() => { goal.current = target }, [target])
  // shortcut: loads every page on the way, fine for some thousand messages. Needs pages around one message when chats grow longer.
  useEffect(() => {
    if (!goal.current) return
    const { id } = goal.current, row = document.getElementById(id)
    if (!state.chat.messages.some((m) => m.id === id) && hasOlder) return void chat.older().then((loaded) => { if (!loaded) goal.current = null })
    goal.current = null
    if (!row) return
    atEnd.current = false
    row.scrollIntoView({ block: 'center' })
    row.focus({ preventScroll: true })
    row.animate([{ background: 'var(--hover)' }, {}], { duration: 2000, easing: 'ease-in' })
  }, [target, state.chat])
  useEffect(() => {
    const editLast = () => {
      const last = chat.state.chat.messages.findLast((m) => m.author === chat.state.me && m.text)
      if (last) setEditing(last.id)
    }
    window.addEventListener('edit-last', editLast)
    return () => window.removeEventListener('edit-last', editLast)
  }, [chat])

  return (
    <div className="messages" ref={list} tabIndex={0} role="log" aria-label="Messages" onScroll={(e) => {
      const box = e.currentTarget
      // Opening the video shrinks the list and also scrolls it. Only a scroll by the person counts.
      if (box.clientHeight !== height.current) return
      atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40
    }}>
      <div className="column">
        {hasOlder && <button className="quiet older" onClick={() => chat.older()}>Show older messages</button>}
        {state.loaded && !messages.length && <p className="empty">{chat.empty}</p>}
        {messages.map((m, i) => {
          const before = messages[i - 1]
          const newDay = !before || day(before.at) !== day(m.at)
          const lead = newDay || before.author !== m.author || m.at - before.at > GROUP_MS
          return (
            <Fragment key={m.id}>
              {newDay && <h2 className="day">{day(m.at)}</h2>}
              <MessageRow chat={chat} state={state} message={m} lead={lead} fresh={m.at > openedAt} onShow={onShow} onReply={onReply}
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

function MessageRow({ chat, state, message: m, lead, fresh, editing, onEdit, onShow, onReply }: {
  chat: ChatSource; state: ChatSource['state']; message: Message; lead: boolean; fresh: boolean; editing: boolean; onEdit(on: boolean): void
  onShow(id: string): void; onReply?(message: Message): void
}) {
  const [picking, setPicking] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const parts = nameParts(m.text, chat.people.map((id) => chat.nameOf(id)))
  const called = m.author !== state.me && parts.some((p) => p.name === chat.nameOf(state.me))
  const mine = m.author === state.me
  const reactions = reactionList(state.chat, m.id, state.me)
  const react = (emoji: string) => { setPicking(false); void chat.react(m, emoji) }

  return (
    <article id={m.id} tabIndex={-1} className="message" data-lead={lead} data-fresh={fresh} data-state={m.state} data-called={called}
      onKeyDown={(e) => { if (e.key === 'Escape') { setPicking(false); setDeleting(false) } }}>
      {lead && <div className="byline"><strong style={{ '--own-hue': chat.hueOf(m.author) } as CSSProperties}>{chat.nameOf(m.author)}</strong><time>{clock(m.at)}</time></div>}
      {m.reply && <Quote chat={chat} state={state} id={m.reply} onShow={onShow} />}
      {m.unreadable ? <p className="problem">This message could not be decrypted.</p>
        : editing ? <EditBox message={m} onDone={(text) => { onEdit(false); if (text && text !== m.text) void chat.edit(m, text) }} />
          : m.text && <p className="text">{parts.map((p, i) => (p.name ? <Mention key={i} chat={chat} name={p.name} text={p.text} /> : <Linked key={i} text={p.text} />))}{m.edited && <span className="note"> edited</span>}</p>}
      {m.file && <Attachment key={m.file.id} chat={chat} state={state} message={m} />}
      {m.state === 'waiting' && chat.waitingNote && <p className="note">{chat.waitingNote}</p>}
      {m.state === 'failed' && <p className="problem">Not sent. <button className="link" onClick={() => void chat.retrySend(m)}>Try again</button></p>}
      {reactions.length > 0 && (
        <div className="reactions">
          {reactions.map((r) => (
            <button key={r.emoji} data-mine={r.mine} aria-pressed={r.mine} aria-label={`${r.emoji} ${r.count}`} onClick={() => react(r.emoji)}>
              {r.emoji}{r.count > 1 && <span>{r.count}</span>}
            </button>
          ))}
        </div>
      )}
      {deleting && (
        <div className="edit">
          <p>Delete this message for everyone?</p>
          <div className="row"><button className="main" onClick={() => void chat.erase(m)}>Delete</button><button className="quiet" autoFocus onClick={() => setDeleting(false)}>Cancel</button></div>
        </div>
      )}
      {m.state === 'sent' && !editing && !deleting && (
        <div className="actions" data-open={picking}>
          <button aria-label="React" title="React" aria-expanded={picking} onClick={() => setPicking(!picking)}><SmilePlus size={17} /></button>
          {onReply && <button aria-label="Reply" title="Reply" onClick={() => onReply(m)}><Reply size={17} /></button>}
          {mine && m.text && <button aria-label="Edit" title="Edit" onClick={() => onEdit(true)}><Pencil size={16} /></button>}
          {mine && <button aria-label="Delete" title="Delete" onClick={() => setDeleting(true)}><Trash2 size={16} /></button>}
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

/** The start of the message that was answered. A click goes there. */
function Quote({ chat, state, id, onShow }: { chat: ChatSource; state: ChatSource['state']; id: string; onShow(id: string): void }) {
  const message = state.chat.messages.find((m) => m.id === id)
  if (message?.deleted || (!message && !state.chat.hasOlder)) return <p className="quote note">Deleted message</p>
  return (
    <button className="quote" onClick={() => onShow(id)}>
      {message && <strong style={{ '--own-hue': chat.hueOf(message.author) } as CSSProperties}>{chat.nameOf(message.author)}</strong>}
      <span className="note">{message ? message.text || message.file?.name : 'An earlier message'}</span>
    </button>
  )
}

function Mention({ chat, name, text }: { chat: ChatSource; name: string; text: string }) {
  return <strong className="mention" style={{ '--own-hue': chat.hueOf(chat.people.find((id) => chat.nameOf(id) === name)!) } as CSSProperties}>{text}</strong>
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

function Attachment({ chat, state, message }: { chat: ChatSource; state: ChatSource['state']; message: Message }) {
  const file = message.file!
  const where = chat.fileState?.(message)
  const here = !where || where.state === 'here'
  const [url, setUrl] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const full = useRef<HTMLDialogElement>(null)
  const [broken, setBroken] = useState(false)
  const picture = isPicture(file) && !broken

  useEffect(() => {
    if (!picture || !here) return
    let made = ''
    let gone = false
    chat.openFile(file).then((blob) => { if (!gone) setUrl((made = URL.createObjectURL(blob))) }, (e: Error) => setProblem(e.message))
    return () => { gone = true; if (made) URL.revokeObjectURL(made) }
  }, [here])

  const download = async () => {
    setBusy(true)
    if (chat.saveFile) await chat.saveFile(message)
    else await chat.openFile(file).then((blob) => save(blob, file.name), (e: Error) => setProblem(e.message))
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
  if (picture && !problem && (here || (where.state === 'loading' && !busy))) return <div className="picture-loading" role="status">Loading picture</div>
  const note = problem
    || (here ? fileSize(file.size)
      : where.state === 'remote' ? `${fileSize(file.size)}, on ${where.from ?? 'a member'}'s computer`
        : where.state === 'loading' ? `${fileSize(where.done)} of ${fileSize(file.size)}`
          : where.state === 'failed' ? 'Could not be loaded. The space for group files may be full.'
            : message.author === state.me ? 'No longer on this computer' : `Available when ${where.from ?? 'someone who has it'} is online`)
  return (
    <div className="file">
      <FileIcon size={20} aria-hidden="true" />
      <span className="file-name">{file.name}</span>
      <span className="note">{note}</span>
      {where?.state === 'loading' && <progress value={where.done} max={file.size} aria-label={`Loading ${file.name}`} />}
      {!problem && !(picture && here) && where?.state !== 'away' && <button disabled={busy} onClick={download}><ArrowDownToLine size={17} />{busy ? 'Loading' : 'Save'}</button>}
    </div>
  )
}
