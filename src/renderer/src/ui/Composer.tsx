import { Paperclip, SendHorizontal } from 'lucide-react'
import { useRef, useState } from 'react'
import type { ChatSource } from '../lib/chat'

const MAX_TEXT = 8000

export function Composer({ chat, to }: { chat: ChatSource; to: string }) {
  const [text, setText] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const sendFiles = (files: FileList | null) => { for (const file of files ?? []) void chat.sendFile(file) }
  const send = () => {
    if (!text.trim()) return
    void chat.send(text.trim())
    setText('')
  }
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); send() }}>
      <button type="button" className="control" aria-label="Attach files" title="Attach files" onClick={() => picker.current!.click()}><Paperclip /></button>
      <input ref={picker} type="file" multiple hidden onChange={(e) => { sendFiles(e.target.files); e.target.value = '' }} />
      <textarea value={text} autoFocus maxLength={MAX_TEXT} rows={1} aria-label={`Message ${to}`} placeholder={`Write to ${to}`}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); sendFiles(e.clipboardData.files) } }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
          if (e.key === 'ArrowUp' && !text) { e.preventDefault(); window.dispatchEvent(new Event('edit-last')) }
        }} />
      <button className="control" aria-label="Send" title="Send" disabled={!text.trim()}><SendHorizontal /></button>
    </form>
  )
}
