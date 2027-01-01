import { otherMember, type Item, type MemberId } from '../../../../shared/protocol'
import { decryptJson, itemContext } from './crypto'

export interface SavedFile { id: string; name: string; type: string; size: number; chunks: number }
export interface MessageBody { text: string; file?: SavedFile }
export interface Message extends MessageBody {
  id: string
  author: MemberId
  at: number
  edited: boolean
  state: 'sent' | 'waiting' | 'failed'
  /** The stored text could not be decrypted. */
  unreadable?: boolean
}
export interface Chat {
  messages: Message[]
  reactions: Record<string, Partial<Record<MemberId, string[]>>>
  names: Partial<Record<MemberId, string>>
  /** Colour each person picked, 0 to 360. */
  hues: Partial<Record<MemberId, number>>
  hasOlder: boolean
}
/** Until someone picks a colour. The two are different, so names never look alike by chance. */
export const defaultHue = (id: MemberId) => (id === 'a' ? 150 : 250)
export const emptyChat: Chat = { messages: [], reactions: {}, names: {}, hues: {}, hasOlder: false }

export type OpenItem = { item: Item; value: unknown }

export const openItems = (key: CryptoKey, items: Item[]): Promise<OpenItem[]> =>
  Promise.all(items.map(async (item) => ({
    item,
    value: await decryptJson(key, item.body, itemContext(item)).catch(() => null)
  })))

const byTime = (a: Message, b: Message) =>
  // Waiting messages have no server time yet, so they stay at the end.
  Number(a.state !== 'sent') - Number(b.state !== 'sent') || a.at - b.at

/** Merges stored items into the chat. Safe to apply twice. */
export function applyItems(chat: Chat, opened: OpenItem[], options: { history?: boolean; more?: boolean } = {}): Chat {
  const messages = new Map(chat.messages.map((m) => [m.id, m]))
  const reactions = { ...chat.reactions }
  const names = { ...chat.names }
  const hues = { ...chat.hues }
  const hasOlder = options.history ? !!options.more : chat.hasOlder
  const oldest = chat.messages.find((m) => m.state === 'sent')?.at ?? 0

  for (const { item, value } of opened) {
    if (item.kind === 'msg') {
      // An edit of a message on a page that is not loaded yet arrives with that page.
      if (!options.history && hasOlder && !messages.has(item.id) && item.at < oldest) continue
      const body = value as MessageBody | null
      messages.set(item.id, {
        id: item.id, author: item.author, at: item.at, edited: item.editedAt !== null, state: 'sent',
        text: body?.text ?? '', file: body?.file, unreadable: body === null
      })
    } else if (item.kind === 'react' && item.target) {
      reactions[item.target] = { ...reactions[item.target], [item.author]: (value as string[] | null) ?? [] }
    } else if (item.kind === 'profile' && value) {
      const { name, hue } = value as { name: string; hue?: unknown }
      names[item.author] = name
      if (Number.isFinite(hue)) hues[item.author] = hue as number
    }
  }
  return { messages: [...messages.values()].sort(byTime), reactions, names, hues, hasOlder }
}

export const addWaiting = (chat: Chat, message: Message): Chat =>
  ({ ...chat, messages: [...chat.messages.filter((m) => m.id !== message.id), message].sort(byTime) })

export const setMessageState = (chat: Chat, id: string, state: Message['state']): Chat =>
  ({ ...chat, messages: chat.messages.map((m) => (m.id === id ? { ...m, state } : m)) })

/** Reactions on one message as shown: each emoji once, with who used it. */
export function reactionList(chat: Chat, id: string, me: MemberId) {
  const mine = chat.reactions[id]?.[me] ?? []
  const theirs = chat.reactions[id]?.[otherMember(me)] ?? []
  return [...new Set([...mine, ...theirs])].map((emoji) => ({
    emoji, mine: mine.includes(emoji), count: Number(mine.includes(emoji)) + Number(theirs.includes(emoji))
  }))
}

export const toggled = (list: string[], emoji: string) =>
  list.includes(emoji) ? list.filter((e) => e !== emoji) : [...list, emoji]
