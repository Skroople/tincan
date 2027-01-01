import { GROUP_PROTOCOL, type GroupCode, type Roster } from '../../../../../shared/group'
import { decryptJson, encryptJson, fromBase64Url, toBase64Url } from '../crypto'
import { sign, validRoster, verify } from './identity'

// How a guest and a host prove who they are, in four messages through the meeting point:
//   1 knock   guest: fresh key
//   2 hi      host:  fresh key, and sealed: who it is, signed, and the member list
//   3 offer   guest: sealed: who it is, signed, and its connection data. A newcomer adds proof that it has the code.
//   4 answer  host:  sealed: its connection data, or why not
// The fresh keys and the creator's key together open the sealed parts. The meeting point never sees the creator's
// key, so it can neither read along nor pretend to be a guest. Connection data, and with it the IP address, is sent
// only after the other side was checked.

export interface Context { code: GroupCode; me: string; key: string; roster: Roster | null }
export type Send = (body: string) => void
export interface Refusal { why: 'removed' | 'stranger' | 'full' | 'version' | 'not-creator'; roster?: Roster }
/** A host that proved who it is. `roster` is the newest member list of both. */
export interface Known { id: string; roster: Roster; offer(sdp: string): Promise<{ sdp: string } | Refusal> }
export interface Gate {
  /** `roster` is the guest's list when it is newer than the host's. */
  admit(id: string, invited: boolean, roster: Roster | null): Promise<Refusal | null>
  answer(id: string, sdp: string): Promise<string>
}
type Message =
  | { t: 'knock'; p: number; e: string } | { t: 'hi'; e: string; box: string } | { t: 'version' }
  | { t: 'offer'; box: string } | { t: 'answer'; box: string }

const HI_MS = 5000
const encoder = new TextEncoder()

function read(body: string): Message | null {
  try { return JSON.parse(body) } catch { return null }
}

async function freshKey() {
  const pair = await crypto.subtle.generateKey('X25519', false, ['deriveBits']) as CryptoKeyPair
  return { secret: pair.privateKey, e: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))) }
}

async function sharedKey(secret: CryptoKey, theirs: string, creator: string, guest: string, host: string) {
  const other = await crypto.subtle.importKey('raw', fromBase64Url(theirs), 'X25519', false, [])
  const bits = await crypto.subtle.deriveBits({ name: 'X25519', public: other }, secret, 256)
  const base = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: fromBase64Url(creator), info: encoder.encode(`tincan2:handshake:${guest}:${host}`) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  )
}

const proofKey = (secret: string, use: 'sign' | 'verify') =>
  crypto.subtle.importKey('raw', fromBase64Url(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [use])
const proofOf = (id: string, guest: string, host: string) => encoder.encode(`tincan2:join:${id}:${guest}:${host}`)

const newest = (a: Roster | null, b: Roster) => (a && a.v >= b.v ? a : b)

// ---- the guest ----

export function knock(context: Context, send: Send, patience = HI_MS) {
  const { code, me } = context
  const waiting = new Map<Message['t'], (m: Message) => void>()
  const say = (m: Message) => send(JSON.stringify(m))
  const next = <T extends Message['t']>(t: T, ms: number) => new Promise<Extract<Message, { t: T }> | { t: 'version' }>((ok, no) => {
    const timer = setTimeout(() => no(new Error('no-answer')), ms)
    const done = (m: Message) => { clearTimeout(timer); waiting.clear(); ok(m as never) }
    waiting.set(t, done)
    waiting.set('version', done)
  })

  const host = (async (): Promise<Known | Refusal> => {
    const mine = await freshKey()
    const reply = next('hi', patience)
    say({ t: 'knock', p: GROUP_PROTOCOL, e: mine.e })
    const hi = await reply
    if (hi.t === 'version') return { why: 'version' }
    const key = await sharedKey(mine.secret, hi.e, code.creator, mine.e, hi.e)
    const box = await decryptJson<{ id: string; sig: string; roster: Roster }>(key, hi.box, 'hi')
    if (!(await validRoster(code, box.roster))) throw new Error('bad-host')
    if (!(await verify(box.id, 'host', [code.group, mine.e, hi.e], box.sig))) throw new Error('bad-host')

    const roster = newest(context.roster, box.roster)
    if (roster.removed.includes(me)) return { why: 'removed', roster }
    if (!roster.members.includes(box.id)) throw new Error('bad-host')
    const joining = !roster.members.includes(me)
    if (joining && box.id !== code.creator) return { why: 'not-creator' }

    return {
      id: box.id, roster,
      async offer(sdp) {
        const proof = joining
          ? toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', await proofKey(code.secret, 'sign'), proofOf(me, mine.e, hi.e))))
          : undefined
        const sig = await sign(context.key, 'guest', [code.group, mine.e, hi.e])
        // The host collects its own addresses before it answers.
        const answer = next('answer', patience * 2)
        say({ t: 'offer', box: await encryptJson(key, { id: me, sig, proof, sdp, roster: roster === box.roster ? null : roster }, 'offer') })
        const message = await answer
        if (message.t === 'version') return { why: 'version' }
        return decryptJson(key, message.box, 'answer')
      }
    }
  })()
  return { receive(body: string) { const m = read(body); if (m) waiting.get(m.t)?.(m) }, host }
}

// ---- the host, for one guest ----

/** `context` is read again for each message, because the member list changes while guests arrive. */
export function answerGuest(context: () => Context, send: Send, gate: Gate) {
  const say = (m: Message) => send(JSON.stringify(m))
  let open: { key: CryptoKey; guest: string; host: string } | null = null
  let knocked = ''

  async function hi(m: Extract<Message, { t: 'knock' }>) {
    const { code, me, key: own, roster } = context()
    if (typeof m.e !== 'string' || m.e === knocked || !roster) return
    if (m.p !== GROUP_PROTOCOL) return say({ t: 'version' })
    knocked = m.e
    const mine = await freshKey()
    const key = await sharedKey(mine.secret, m.e, code.creator, m.e, mine.e)
    const sig = await sign(own, 'host', [code.group, m.e, mine.e])
    open = { key, guest: m.e, host: mine.e }
    say({ t: 'hi', e: mine.e, box: await encryptJson(key, { id: me, sig, roster }, 'hi') })
  }

  async function offer(m: Extract<Message, { t: 'offer' }>) {
    if (!open) return
    const { key, guest, host } = open
    const { code, roster } = context()
    const box = await decryptJson<{ id: string; sig: string; proof?: string; sdp: string; roster: Roster | null }>(key, m.box, 'offer')
    if (open?.key !== key) return
    open = null // One answer for each knock.
    if (!(await verify(box.id, 'guest', [code.group, guest, host], box.sig)) || typeof box.sdp !== 'string') return
    const invited = typeof box.proof === 'string' && await crypto.subtle.verify(
      'HMAC', await proofKey(code.secret, 'verify'), fromBase64Url(box.proof), proofOf(box.id, guest, host))
    const theirs = box.roster && box.roster.v > roster!.v && await validRoster(code, box.roster) ? box.roster : null
    const refusal = await gate.admit(box.id, invited, theirs)
    say({ t: 'answer', box: await encryptJson(key, refusal ?? { sdp: await gate.answer(box.id, box.sdp) }, 'answer') })
  }

  return {
    receive(body: string) {
      const m = read(body)
      // What cannot be read or proved is dropped. The other side gives up by itself.
      if (m?.t === 'knock') hi(m).catch(() => {})
      else if (m?.t === 'offer') offer(m).catch(() => {})
    }
  }
}
