import {
  MAX_GROUP_NAME, MAX_ITEM_CHARS, MAX_MEMBERS, type GroupCode, type GroupItem, type Roster
} from '../../../../../shared/group'
import * as codes from '../crypto'

const { fromBase64Url, toBase64Url } = codes
const encoder = new TextEncoder()
const PREFIX = 'tincan2.'
const ID = /^[A-Za-z0-9_-]{43}$/
const MESSAGE_ID = /^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{16}$/
/** PCs whose clock is a little off may still write. */
const MAX_AHEAD_MS = 3_600_000
const MAX_REMOVED = 200

// ---- codes ----

export const encodeGroupCode = ({ group, creator, secret, server }: GroupCode) =>
  codes.encodeCode(PREFIX, [group, creator, secret].flatMap((part) => [...fromBase64Url(part)]), server)

/** Reads both kinds of code, so there is one box for them. */
export async function decodeCode(text: string): Promise<{ kind: 'two'; invite: codes.Invite } | { kind: 'group'; code: GroupCode } | null> {
  const invite = await codes.decodeInvite(text)
  if (invite) return { kind: 'two', invite }
  const parts = await codes.decodeCode(PREFIX, 64, text)
  if (!parts) return null
  const part = (from: number, to: number) => toBase64Url(parts.head.subarray(from, to))
  return { kind: 'group', code: { group: part(0, 16), creator: part(16, 48), secret: part(48, 64), server: parts.server } }
}

// ---- keys and signatures ----

export async function newMember() {
  const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair
  const raw = async (format: 'raw' | 'pkcs8', key: CryptoKey) => toBase64Url(new Uint8Array(await crypto.subtle.exportKey(format, key)))
  return { me: await raw('raw', pair.publicKey), key: await raw('pkcs8', pair.privateKey) }
}

const imported = new Map<string, Promise<CryptoKey>>()
function importKey(format: 'raw' | 'pkcs8', key: string) {
  let found = imported.get(key)
  if (!found) {
    found = crypto.subtle.importKey(format, fromBase64Url(key), 'Ed25519', false, [format === 'raw' ? 'verify' : 'sign'])
    imported.set(key, found)
    found.catch(() => imported.delete(key))
  }
  return found
}
/** `context` keeps a signature made for one purpose from counting for another. */
const bytes = (context: string, value: unknown) => encoder.encode(`tincan2:${context}\n${JSON.stringify(value)}`)

export async function sign(key: string, context: string, value: unknown) {
  return toBase64Url(new Uint8Array(await crypto.subtle.sign('Ed25519', await importKey('pkcs8', key), bytes(context, value))))
}
export async function verify(member: string, context: string, value: unknown, sig: string) {
  if (!ID.test(member) || typeof sig !== 'string') return false
  try {
    return await crypto.subtle.verify('Ed25519', await importKey('raw', member), fromBase64Url(sig), bytes(context, value))
  } catch {
    return false
  }
}

// ---- messages, reactions, profiles ----

const itemFields = (group: string, i: Omit<GroupItem, 'sig'>) => [group, i.id, i.kind, i.author, i.target, i.at, i.v, i.body]

/** Starts with the author's key, so nobody can use the ID of another person's message. */
export const newItemId = (author: string) => `${author.slice(0, 16)}.${codes.randomId(12)}`
export const reactionId = (target: string, author: string) => `r:${target}:${author}`
export const profileId = (author: string) => `p:${author}`

export async function signItem(key: string, group: string, item: Omit<GroupItem, 'sig'>): Promise<GroupItem> {
  return { ...item, sig: await sign(key, 'item', itemFields(group, item)) }
}

/** Everything that comes from another PC passes through here before it is stored or shown. */
export async function validItem(group: string, roster: Roster, item: unknown, now: number) {
  const i = item as GroupItem | null
  if (typeof i?.id !== 'string' || typeof i.body !== 'string' || i.body.length > MAX_ITEM_CHARS) return false
  if (!Number.isSafeInteger(i.at) || i.at <= 0 || i.at > now + MAX_AHEAD_MS || !Number.isSafeInteger(i.v) || i.v < 1) return false
  if (!roster.members.includes(i.author) && !roster.removed.includes(i.author)) return false
  const idFits =
    i.kind === 'msg' ? i.target === null && MESSAGE_ID.test(i.id) && i.id.startsWith(i.author.slice(0, 16))
    : i.kind === 'react' ? MESSAGE_ID.test(i.target ?? '') && i.id === reactionId(i.target!, i.author)
    : i.kind === 'profile' && i.target === null && i.id === profileId(i.author)
  return idFits && verify(i.author, 'item', itemFields(group, i), i.sig)
}

/** Whether `a` replaces `b`. Every PC decides the same, whatever arrived first. */
export const newer = (a: Pick<GroupItem, 'v' | 'sig'>, b: Pick<GroupItem, 'v' | 'sig'> | undefined) =>
  !b || a.v > b.v || (a.v === b.v && a.sig > b.sig)

// ---- the member list ----

const rosterFields = (r: Omit<Roster, 'sig'>) => [r.group, r.v, r.name, r.creator, r.members, r.removed]

export async function signRoster(key: string, roster: Omit<Roster, 'sig'>): Promise<Roster> {
  return { ...roster, sig: await sign(key, 'roster', rosterFields(roster)) }
}

export async function validRoster(code: GroupCode, roster: unknown) {
  const r = roster as Roster | null
  if (r?.group !== code.group || r.creator !== code.creator || !Number.isSafeInteger(r.v) || r.v < 1) return false
  if (typeof r.name !== 'string' || !r.name || r.name.length > MAX_GROUP_NAME) return false
  if (!Array.isArray(r.members) || !Array.isArray(r.removed) || r.members.length > MAX_MEMBERS || r.removed.length > MAX_REMOVED) return false
  const everyone = [...r.members, ...r.removed]
  if (!everyone.every((id) => typeof id === 'string' && ID.test(id)) || new Set(everyone).size !== everyone.length) return false
  return r.members.includes(r.creator) && verify(r.creator, 'roster', rosterFields(r), r.sig)
}
