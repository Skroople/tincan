import { X } from 'lucide-react'
import { type CSSProperties, useEffect, useMemo, useState } from 'react'
import type { ChatSource, Message } from '../lib/chat'
import { matches } from '../lib/words'

const SHOWN = 100
const { format: when } = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** Lies over the chat. It reads the whole history from the newest message back, and shows what it finds on the way. */
export function Search({ chat, onShow, onClose }: { chat: ChatSource; onShow(id: string): void; onClose(): void }) {
  const [query, setQuery] = useState('')
  const [messages, setMessages] = useState<Message[]>(chat.state.chat.messages)
  const [progress, setProgress] = useState<'reading' | 'whole' | 'cut'>('reading')
  const started = !!query.trim()

  useEffect(() => {
    if (!started) return
    let on = true
    const shown = ({ messages }: ChatSource['state']['chat']) => {
      if (on) setMessages((known) => (messages.length >= known.length ? messages : known))
      return on
    }
    void chat.everything(shown).then((whole) => { if (on) setProgress(whole ? 'whole' : 'cut') })
    return () => { on = false }
  }, [chat, started])

  const found = useMemo(() => messages.filter((m) => !m.deleted && matches(m, query)).reverse(), [messages, query])
  const status = !started ? ''
    : found.length > SHOWN ? `The newest ${SHOWN} of ${found.length}. Add a word to find less.`
      : progress === 'reading' ? 'Searching older messages'
        : progress === 'cut' ? 'No connection, so older messages are missing.'
          : found.length ? '' : 'Nothing found.'
  return (
    <div className="search" role="search" onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}>
      <div className="search-box">
        <input type="search" value={query} autoFocus aria-label={`Search in ${chat.name}`} placeholder="Search messages and files" onChange={(e) => setQuery(e.target.value)} />
        <button className="control" aria-label="Close search" title="Close" onClick={onClose}><X /></button>
      </div>
      <p className="note" role="status">{status}</p>
      <ul>
        {found.slice(0, SHOWN).map((m) => (
          <li key={m.id}>
            <button onClick={() => onShow(m.id)}>
              <span className="byline"><strong style={{ '--own-hue': chat.hueOf(m.author) } as CSSProperties}>{chat.nameOf(m.author)}</strong><time>{when(m.at)}</time></span>
              <span className="text">{m.text || m.file?.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
