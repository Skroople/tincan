export type Bytes = Uint8Array<ArrayBuffer>

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export function toBase64Url(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}
export function fromBase64Url(text: string): Bytes {
  return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
}
export const randomId = (bytes = 16) => toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))

// ---- invite code ----

export interface Invite { conversation: string; secret: string; server: string }

const PREFIX = 'tincan1.'

export const newInvite = (server: string): Invite => ({ conversation: randomId(16), secret: randomId(32), server })

export const encodeInvite = ({ conversation, secret, server }: Invite) =>
  encodeCode(PREFIX, [...fromBase64Url(conversation), ...fromBase64Url(secret)], server)

/** Returns null for anything that is not a complete, undamaged code. */
export async function decodeInvite(code: string): Promise<Invite | null> {
  const parts = await decodeCode(PREFIX, 48, code)
  return parts && {
    conversation: toBase64Url(parts.head.subarray(0, 16)), secret: toBase64Url(parts.head.subarray(16)), server: parts.server
  }
}

/** A code is its prefix and then, in base64url: ids and keys, the first 4 bytes of SHA-256 over the rest, server address. */
export async function encodeCode(prefix: string, head: number[], server: string) {
  const rest = [...encoder.encode(server)]
  const sum = await checksum(new Uint8Array([...head, ...rest]))
  return prefix + toBase64Url(new Uint8Array([...head, ...sum, ...rest]))
}
export async function decodeCode(prefix: string, headLength: number, code: string) {
  const text = code.replace(/\s/g, '')
  if (!text.startsWith(prefix)) return null
  try {
    const bytes = fromBase64Url(text.slice(prefix.length))
    if (bytes.length < headLength + 5) return null
    const head = bytes.slice(0, headLength), rest = bytes.subarray(headLength + 4)
    const sum = await checksum(new Uint8Array([...head, ...rest]))
    if (!sum.every((b, i) => b === bytes[headLength + i])) return null
    const server = serverAddress(decoder.decode(rest))
    return server ? { head, server } : null
  } catch {
    return null
  }
}

async function checksum(bytes: Bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).subarray(0, 4)
}

/** Accepts `name.workers.dev` or a full address. Plain http is only for a server on this computer. */
export function serverAddress(input: string): string | null {
  const text = input.trim()
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    return url.protocol === 'https:' || local ? url.origin : null
  } catch {
    return null
  }
}

// ---- encryption ----

/** The server learns `roomToken` only. It cannot be turned back into the secret or the content key. */
export async function deriveKeys(secret: string) {
  const base = await crypto.subtle.importKey('raw', fromBase64Url(secret), 'HKDF', false, ['deriveBits', 'deriveKey'])
  const hkdf = (info: string) => ({
    name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('tincan-v1'), info: encoder.encode(info)
  })
  const roomToken = toBase64Url(new Uint8Array(await crypto.subtle.deriveBits(hkdf('room-token'), base, 256)))
  const contentKey = await crypto.subtle.deriveKey(
    hkdf('content-key'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  )
  return { roomToken, contentKey }
}

/** `context` is checked on decryption, so the server cannot move a ciphertext to another place or author. */
export async function encryptBytes(key: CryptoKey, data: BufferSource, context: string): Promise<Bytes> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, key, data)
  const out = new Uint8Array(12 + sealed.byteLength)
  out.set(iv)
  out.set(new Uint8Array(sealed), 12)
  return out
}
export async function decryptBytes(key: CryptoKey, data: Bytes, context: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: data.subarray(0, 12), additionalData: encoder.encode(context) }, key, data.subarray(12)
  ))
}

export const encryptJson = async (key: CryptoKey, value: unknown, context: string) =>
  toBase64Url(await encryptBytes(key, encoder.encode(JSON.stringify(value)), context))
export const decryptJson = async <T>(key: CryptoKey, body: string, context: string): Promise<T> =>
  JSON.parse(decoder.decode(await decryptBytes(key, fromBase64Url(body), context)))

export const itemContext = (i: { id: string; kind: string; author: string }) => `${i.id}:${i.kind}:${i.author}`
export const chunkContext = (file: string, index: number, count: number) => `${file}:${index}:${count}`
