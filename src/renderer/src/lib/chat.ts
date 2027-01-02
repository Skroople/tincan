import type { GroupFile } from '../../../../shared/group'
import type { Item, MemberId } from '../../../../shared/protocol'
import { decryptJson, itemContext } from './crypto'
import type { FileProgress } from './group/files'

export interface SavedFile { id: string; name: string; type: string; size: number; chunks: number }
/** On the server in a two-person chat, on the members' computers in a group. */
export type AnyFile = SavedFile | GroupFile
export interface MessageBody {
  text: string
  file?: AnyFile
  /** The message this one answers. */
  reply?: string
  /** Its author deleted it. The rest is empty then. */
  deleted?: boolean
}
export interface Message extends MessageBody {
  id: string
  author: string
  at: number
  edited: boolean
  state: 'sent' | 'waiting' | 'failed'
  /** The stored text could not be decrypted. */
  unreadable?: boolean
}
export interface Chat {
  messages: Message[]
  reactions: Record<string, Record<string, string[]>>
  names: Record<string, string>
  /** Colour each person picked, 0 to 360. */
  hues: Record<string, number>
  hasOlder: boolean
}
export interface Upload { id: string; name: string; done: number; error?: string }

/** What the message list and the text box need. Two-person chats and groups both provide it. */
export interface ChatSource {
  readonly id: string
  /** Of the other person, or of the group. */
  readonly name: string
  readonly state: { me: string; chat: Chat; loaded: boolean; uploads: Upload[]; notice: string | null; typing: string[] }
  /** Everyone in the chat, this person too. */
  readonly people: string[]
  readonly unread: number
  /** Shown while there are no messages. */
  readonly empty: string
  /** Shown under a message that could not be sent yet. */
  readonly waitingNote: string
  subscribe(listener: () => void): () => void
  seen(): void
  notice(text: string | null): void
  send(text: string, reply?: string): Promise<void>
  /** Takes the message away from everyone. */
  erase(message: Message): Promise<void>
  /** This person pressed a key. */
  typing(): void
  sendFile(file: File): Promise<void> | void
  dismissUpload(id: string): void
  edit(message: Message, text: string): Promise<void>
  react(message: Message, emoji: string): Promise<void>
  retrySend(message: Message): Promise<void>
  /** Resolves to false when nothing could be loaded. */
  older(): Promise<boolean>
  /**
   * Goes back through the whole history without showing it. `shown` gets all that is known so far, after each part, and returns
   * whether to go on. Resolves to false when the connection ended before the beginning was reached.
   */
  everything(shown: (chat: Chat) => boolean): Promise<boolean>
  nameOf(id: string): string
  hueOf(id: string): number
  openFile(file: AnyFile): Promise<Blob>
  /** Groups only: whether the file is on this computer, and whose has it if not. */
  /** `from` is null when the person who sent it is no longer in the group. */
  fileState?(message: Message): FileProgress & { from: string | null }
  saveFile?(message: Message): Promise<void>
}

/** What was decrypted, with only the fields that belong there. */
export function messageBody(value: unknown): MessageBody | null {
  const { text, file, reply, deleted } = (value ?? {}) as Record<string, unknown>
  if (typeof text !== 'string') return null
  if (deleted === true) return { text: '', deleted }
  return { text, ...(file ? { file: file as AnyFile } : {}), ...(typeof reply === 'string' && reply.length <= 100 ? { reply } : {}) }
}

/** Until someone picks a colour. The two are different, so names never look alike by chance. */
export const defaultHue = (id: MemberId) => (id === 'a' ? 150 : 250)
/** The same for groups, by place in the list of members. */
export const placeHue = (place: number) => [150, 250, 30, 330, 90, 200][Math.max(0, place) % 6]
export const emptyChat: Chat = { messages: [], reactions: {}, names: {}, hues: {}, hasOlder: false }

export interface OpenItem {
  item: Pick<Item, 'id' | 'kind' | 'target' | 'at' | 'editedAt'> & { author: string }
  value: unknown
  /** Only this computer has it so far. */
  waiting?: boolean
}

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

  for (const { item, value, waiting } of opened) {
    if (item.kind === 'msg') {
      // An edit of a message on a page that is not loaded yet arrives with that page.
      if (!options.history && hasOlder && !messages.has(item.id) && item.at < oldest) continue
      const body = messageBody(value)
      messages.set(item.id, {
        ...(body ?? { text: '' }), id: item.id, author: item.author, at: item.at, edited: item.editedAt !== null,
        state: waiting ? 'waiting' : 'sent', unreadable: body === null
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

/** The last `count` messages, so that a long history does not fill the screen's memory. The rest loads on request. */
export const newest = (chat: Chat, count: number): Chat =>
  (chat.messages.length > count ? { ...chat, messages: chat.messages.slice(-count), hasOlder: true } : chat)

export const unreadCount = (chat: Chat, me: string, seenAt: number) =>
  chat.messages.filter((m) => m.author !== me && !m.deleted && m.at > seenAt).length

/** When the person last looked at a chat, by the clock its messages use. Kept over restarts. */
export class LastSeen {
  at: number
  constructor(private chat: string, now: number) {
    const saved = localStorage.getItem(`seen:${chat}`)
    this.at = Number(saved ?? now)
    if (saved === null) this.save()
  }
  private save() { localStorage.setItem(`seen:${this.chat}`, String(this.at)) }
  /** Returns whether that changed anything. */
  look(chat: Chat) {
    const last = chat.messages.reduce((at, m) => (m.state === 'sent' ? Math.max(at, m.at) : at), 0)
    if (last <= this.at) return false
    this.at = last
    this.save()
    return true
  }
  forget() { localStorage.removeItem(`seen:${this.chat}`) }
}

export const addWaiting = (chat: Chat, message: Message): Chat =>
  ({ ...chat, messages: [...chat.messages.filter((m) => m.id !== message.id), message].sort(byTime) })

export const setMessageState = (chat: Chat, id: string, state: Message['state']): Chat =>
  ({ ...chat, messages: chat.messages.map((m) => (m.id === id ? { ...m, state } : m)) })

/** Reactions on one message as shown: each emoji once, mine first, with how many people used it. */
export function reactionList(chat: Chat, id: string, me: string) {
  const { [me]: mine = [], ...others } = chat.reactions[id] ?? {}
  const lists = [mine, ...Object.values(others)]
  return [...new Set(lists.flat())].map((emoji) => ({
    emoji, mine: mine.includes(emoji), count: lists.filter((list) => list.includes(emoji)).length
  }))
}

export const toggled = (list: string[], emoji: string) =>
  list.includes(emoji) ? list.filter((e) => e !== emoji) : [...list, emoji]
