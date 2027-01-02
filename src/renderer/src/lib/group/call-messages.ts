import { MAX_MEMBERS } from '../../../../../shared/group'

/** How many voices one person can hear at once: everybody else. */
export const LINES = MAX_MEMBERS - 1
export const MAX_SDP_CHARS = 20_000

export interface InCall { id: string; muted: boolean; deafened: boolean }
export type CallMessage =
  /** Guest to host. `n` grows with every try, so a late answer to an earlier one is ignored. */
  | { t: 'call-join'; n: number; sdp: string; muted: boolean; deafened: boolean }
  | { t: 'call-state'; muted: boolean; deafened: boolean }
  | { t: 'call-leave' }
  /** Host to guest. */
  | { t: 'call-joined'; n: number; sdp: string }
  /** To every guest when they connect and after every change. `lines`: whose voice is on each of this guest's lines. */
  | { t: 'call'; people: InCall[]; lines: (string | null)[] }

const flags = (m: Record<string, unknown>) =>
  typeof m.muted === 'boolean' && typeof m.deafened === 'boolean' ? { muted: m.muted, deafened: m.deafened } : null
const isSdp = (sdp: unknown): sdp is string => typeof sdp === 'string' && sdp.length <= MAX_SDP_CHARS

/** Null for anything that does not have exactly this shape. Unknown members are left out. */
export function readCallMessage(message: unknown, members: string[]): CallMessage | null {
  const m = (message ?? {}) as Record<string, unknown>
  const { t, n, sdp, people, lines } = m
  const state = flags(m)
  switch (t) {
    case 'call-join': return Number.isSafeInteger(n) && isSdp(sdp) && state ? { t, n: n as number, sdp, ...state } : null
    case 'call-state': return state && { t, ...state }
    case 'call-leave': return { t }
    case 'call-joined': return Number.isSafeInteger(n) && isSdp(sdp) ? { t, n: n as number, sdp } : null
    case 'call': {
      if (!Array.isArray(people) || people.length > MAX_MEMBERS || !Array.isArray(lines) || lines.length !== LINES) return null
      const read = people.map((p) => { const s = p && flags(p); return s && { id: p.id as string, ...s } })
      if (read.includes(null)) return null
      return { t, people: read.filter((p) => members.includes(p!.id)) as InCall[], lines: lines.map((id) => (members.includes(id) ? id : null)) }
    }
    default: return null
  }
}

/** Keeps everyone on the line they have. Newcomers get the first free one. */
export function assignLines(before: (string | null)[], others: string[]): (string | null)[] {
  const lines = before.map((id) => (id && others.includes(id) ? id : null))
  for (const id of others) if (!lines.includes(id)) lines[lines.indexOf(null)] = id
  return lines
}
