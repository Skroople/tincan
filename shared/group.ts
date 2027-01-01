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
