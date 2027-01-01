export type MemberId = 'a' | 'b'
export type ItemKind = 'msg' | 'react' | 'profile'

/**
 * One stored, encrypted thing. Editing is a second put of the same id by its author.
 * A reaction item holds one member's whole emoji set for one message.
 */
export interface Item {
  id: string
  kind: ItemKind
  author: MemberId
  target: string | null
  at: number
  editedAt: number | null
  seq: number
  body: string
}

export type ClientMessage =
  | { t: 'put'; id: string; kind: ItemKind; target?: string; body: string }
  | { t: 'sync'; since: number }
  | { t: 'history'; before: number }
  | { t: 'signal'; body: string }
  | { t: 'relay-usage'; bytes: number }

export type ServerMessage =
  | { t: 'hello'; you: MemberId; online: boolean; seq: number }
  | { t: 'items'; items: Item[]; reason: 'put' | 'sync' | 'history'; more?: boolean }
  | { t: 'refused'; id: string; error: string }
  | { t: 'presence'; online: boolean }
  | { t: 'signal'; from: MemberId; body: string }
  /** This place is now used by another device. The socket closes right after. */
  | { t: 'replaced' }

export const CHUNK_BYTES = 1024 * 1024
/** AES-GCM adds a 12-byte IV and a 16-byte tag to every chunk. */
export const CHUNK_OVERHEAD = 28
export const MAX_SAVED_FILE_BYTES = 50 * 1024 * 1024
export const MAX_FILE_CHUNKS = MAX_SAVED_FILE_BYTES / CHUNK_BYTES
export const FILE_BUDGET_BYTES = 800 * 1024 * 1024
export const MAX_BODY_CHARS = 64 * 1024
export const MAX_SIGNAL_CHARS = 256 * 1024
export const HISTORY_PAGE = 100
export const RELAY_BUDGET_BYTES = 900 * 1000 ** 3

export const reactionId = (target: string, author: MemberId) => `r:${target}:${author}`
export const profileId = (author: MemberId) => `p:${author}`
export const otherMember = (m: MemberId): MemberId => (m === 'a' ? 'b' : 'a')
