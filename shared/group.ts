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

/** What the main process keeps for groups. Ids and times are readable on disk, everything a person wrote is encrypted. */
export interface GroupStorage {
  list(): Promise<GroupRecord[]>
  save(record: GroupRecord): Promise<void>
  /** Forgets the group with its messages and files. */
  leave(group: string): Promise<void>

  /** Keeps the newest version of each. With `sent` false (your own, not with anyone yet) the given one always replaces. Returns what changed. */
  put(group: string, items: GroupItem[], sent: boolean): Promise<GroupItem[]>
  /** The newest messages before `before` (0: from the end), oldest first, then their reactions and all profiles. */
  page(group: string, before: number, limit: number): Promise<{ items: GroupItem[]; more: boolean }>
  items(group: string, ids: string[]): Promise<GroupItem[]>
  unsent(group: string): Promise<GroupItem[]>
  markSent(group: string, ids: string[]): Promise<void>
  /** One hash per UTC day over everything that was sent, so two PCs quickly find where they differ. */
  days(group: string): Promise<[day: number, hash: string][]>
  index(group: string, day: number): Promise<[id: string, v: number, sig: string][]>

  /** True when the whole file is here. */
  hasFile(group: string, id: string): Promise<boolean>
  startFile(group: string, file: { id: string; size: number }): Promise<void>
  writeChunk(group: string, id: string, index: number, data: ArrayBuffer): Promise<void>
  /** Returns the SHA-256 of the content. With `hash` set and different, deletes the file and throws. */
  finishFile(group: string, id: string, hash?: string): Promise<string>
  readChunk(group: string, id: string, index: number): Promise<ArrayBuffer | null>
  dropFile(group: string, id: string): Promise<void>
  space(): Promise<{ used: number; limit: number }>
  setSpace(limit: number): Promise<void>
}
export const DEFAULT_SPACE = 10 * 1024 ** 3
/** The calls the window may make, as `groups:<name>`. */
export const GROUP_CALLS = Object.keys({
  list: true, save: true, leave: true, put: true, page: true, items: true, unsent: true, markSent: true, days: true, index: true,
  hasFile: true, startFile: true, writeChunk: true, finishFile: true, readChunk: true, dropFile: true, space: true, setSpace: true
} satisfies Record<keyof GroupStorage, true>) as (keyof GroupStorage)[]
