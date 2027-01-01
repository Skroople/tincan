import { ChevronDown } from 'lucide-react'
import { useEffect, useReducer, useRef } from 'react'
import type { ChatSource } from '../lib/chat'

/** The open chat's name. A click shows all chats, and what can be started. */
export function ChatMenu({ chats, open, onOpen, onNew, onGroupSettings }: {
  chats: ChatSource[]; open: ChatSource; onOpen(id: string): void; onNew(step: 'group' | 'join'): void; onGroupSettings?(): void
}) {
  const menu = useRef<HTMLDivElement>(null)
  const [, changed] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const stops = chats.map((c) => c.subscribe(changed))
    return () => { for (const stop of stops) stop() }
  }, [chats])
  const pick = (run: () => void) => () => { menu.current!.hidePopover(); run() }
  const elsewhere = chats.some((c) => c !== open && c.unread)
  return (
    <header className="chat-head">
      <button className="chat-name quiet" popoverTarget="chats" title={open.name}>
        <strong>{open.name}</strong>
        {onGroupSettings && <span className="note">Beta</span>}
        <ChevronDown size={18} aria-hidden="true" />
        {elsewhere && <span className="dot" role="img" aria-label="Unread messages in another chat" />}
      </button>
      <div id="chats" className="menu" popover="auto" ref={menu} aria-label="Chats">
        {chats.map((c) => (
          <button key={c.id} aria-current={c === open ? 'true' : undefined} title={c.name} onClick={pick(() => onOpen(c.id))}>
            <span>{c.name}</span>
            {c !== open && c.unread > 0 && <span className="count" aria-label={`${c.unread} unread`}>{c.unread > 99 ? '99+' : c.unread}</span>}
          </button>
        ))}
        <div>
          <button className="quiet" onClick={pick(() => onNew('group'))}>New group</button>
          <button className="quiet" onClick={pick(() => onNew('join'))}>I have a code</button>
          {onGroupSettings && <button className="quiet" onClick={pick(onGroupSettings)}>Group settings</button>}
        </div>
      </div>
    </header>
  )
}
