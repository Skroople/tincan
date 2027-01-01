/** Types and limits for groups, where one member's PC hosts and the others connect to it. */

// ---- the meeting point, which passes sealed messages between PCs that look for each other ----

export type ToMeeting = { t: 'to'; to: number; body: string }
export type FromMeeting =
  | { t: 'you'; id: number; hosts: number[]; now: number }
  | { t: 'hosts'; hosts: number[] }
  | { t: 'from'; from: number; body: string }

/** Codes the meeting point closes a connection with. */
export const MEETING_CLOSED = { full: 4000, off: 4003, tooLong: 4009, busy: 4029 } as const
export const MAX_MEETING_CHARS = 32 * 1024
export const MEETING_PING_MS = 300_000

// ---- groups ----

/** Apps with different numbers do not connect, and the person is asked to update. */
export const GROUP_PROTOCOL = 1
export const MAX_MEMBERS = 6
export const MAX_GROUP_NAME = 40
export const MAX_ITEM_CHARS = 64 * 1024
export const MAX_GROUP_FILE_BYTES = 2 * 1024 ** 3
/** Pictures up to this size are copied to everyone. Other files wait until somebody wants them. */
export const AUTO_PICTURE_BYTES = 10 * 1024 ** 2
/** Where groups meet unless the person who starts one enters another server. */
export const DEFAULT_MEETING = 'https://tincan.skroople.workers.dev'

/** Who is in the group, signed by the person who created it. A member's ID is their public signing key. */
export interface Roster {
  group: string; v: number; name: string; creator: string; members: string[]; removed: string[]; sig: string
}
export interface GroupItem {
  id: string
  kind: 'msg' | 'react' | 'profile'
  author: string
  target: string | null
  /** Set by the author, by the meeting point's clock. An edit keeps it and raises `v`. */
  at: number
  v: number
  body: string
  sig: string
}
export interface GroupFile { id: string; name: string; type: string; size: number; hash: string }
export interface GroupCode { group: string; creator: string; secret: string; server: string }
/** What one PC knows about one group. */
export interface GroupRecord {
  code: GroupCode
  me: string
  /** The private signing key. */
  key: string
  /** Null until the creator let this PC in. */
  roster: Roster | null
  autoHost: boolean
  removed: boolean
  /** How far the meeting point's clock was ahead of this PC's, in ms. */
  clock: number
}
