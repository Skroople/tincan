import { Paperclip, SendHorizontal, X } from 'lucide-react'
import { type CSSProperties, useEffect, useRef, useState } from 'react'
import type { ChatSource, Message } from '../lib/chat'
import { suggestions } from '../lib/words'

const MAX_TEXT = 8000

export function Composer({ chat, to, reply, onReplied }: {
  chat: ChatSource; to: string
  /** The message that gets an answer. */
  reply: Message | null
  onReplied(): void
}) {
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [picked, setPicked] = useState(0)
  /** Escape closes the names until the next key. */
  const [closed, setClosed] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (reply) box.current!.focus() }, [reply])

  const others = chat.people.filter((id) => id !== chat.state.me)
  const offer = closed ? null : suggestions(text, caret, others.map((id) => chat.nameOf(id)))
  const mention = (name: string) => {
    const start = `${text.slice(0, offer!.at)}@${name} `
    setText(start + text.slice(caret))
    setCaret(start.length)
    requestAnimationFrame(() => box.current?.setSelectionRange(start.length, start.length))
  }
  const sendFiles = (files: FileList | null) => { for (const file of files ?? []) void chat.sendFile(file) }
  const send = () => {
    if (!text.trim()) return
    void chat.send(text.trim(), reply?.id)
    setText('')
    setCaret(0)
    onReplied()
  }
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); send() }}>
      {reply && (
        <div className="replying">
          <span>Replying to <strong>{chat.nameOf(reply.author)}</strong> <span className="note">{reply.text || reply.file?.name}</span></span>
          <button type="button" className="control" aria-label="Cancel reply" title="Cancel reply" onClick={() => { onReplied(); box.current!.focus() }}><X /></button>
        </div>
      )}
      {offer && (
        <div className="names" id="names" role="listbox" aria-label="Mention someone">
          {offer.names.map((name, i) => (
            <button key={i} id={`name-${i}`} type="button" role="option" aria-selected={i === picked % offer.names.length} tabIndex={-1}
              style={{ '--own-hue': chat.hueOf(others.find((id) => chat.nameOf(id) === name)!) } as CSSProperties}
              onMouseDown={(e) => e.preventDefault()} onClick={() => mention(name)}>{name}</button>
          ))}
        </div>
      )}
      <button type="button" className="control" aria-label="Attach files" title="Attach files" onClick={() => picker.current!.click()}><Paperclip /></button>
      <input ref={picker} type="file" multiple hidden onChange={(e) => { sendFiles(e.target.files); e.target.value = '' }} />
      <textarea ref={box} value={text} autoFocus maxLength={MAX_TEXT} rows={1} aria-label={`Message ${to}`} placeholder={`Write to ${to}`}
        aria-controls={offer ? 'names' : undefined} aria-activedescendant={offer ? `name-${picked % offer.names.length}` : undefined}
        onChange={(e) => {
          setText(e.target.value)
          setCaret(e.target.selectionStart)
          setPicked(0)
          setClosed(false)
          if (e.target.value.trim()) chat.typing()
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onBlur={() => setClosed(true)}
        onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); sendFiles(e.clipboardData.files) } }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (offer) {
            const { names } = offer, now = picked % names.length
            if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); return mention(names[now]) }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); return setPicked((now + (e.key === 'ArrowDown' ? 1 : names.length - 1)) % names.length) }
            if (e.key === 'Escape') return setClosed(true)
          }
          if (e.key === 'Escape' && reply) onReplied()
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
          if (e.key === 'ArrowUp' && !text) { e.preventDefault(); window.dispatchEvent(new Event('edit-last')) }
        }} />
      <button className="control" aria-label="Send" title="Send" disabled={!text.trim()}><SendHorizontal /></button>
    </form>
  )
}
