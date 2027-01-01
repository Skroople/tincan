import { CHUNK_BYTES, MAX_SAVED_FILE_BYTES } from '../../../../shared/protocol'
import type { SavedFile } from './chat'
import { chunkContext, decryptBytes, encryptBytes, randomId, type Bytes } from './crypto'

export const fitsOnServer = (size: number) => size <= MAX_SAVED_FILE_BYTES
/** Formats Chromium can draw. Show them only with <img>, where an SVG cannot run scripts. */
export const isPicture = (file: { type: string }) => /^image\/(png|apng|jpeg|gif|webp|avif|bmp|svg\+xml|x-icon)$/.test(file.type)

const PICTURE_ENDINGS: Record<string, string> = {
  png: 'png', apng: 'apng', jpg: 'jpeg', jpeg: 'jpeg', jfif: 'jpeg', gif: 'gif', webp: 'webp', avif: 'avif', bmp: 'bmp', svg: 'svg+xml', ico: 'x-icon'
}
/** Some systems give no type, or an unusual one such as image/jpg. Then the file name decides. */
export function fileType(file: { name: string; type: string }) {
  const ending = PICTURE_ENDINGS[file.name.split('.').pop()!.toLowerCase()]
  return ending && !isPicture(file) && (!file.type || file.type.startsWith('image/')) ? `image/${ending}` : file.type
}

// ---- files saved on the server ----

export class FileStore {
  private opened = new Map<string, Promise<Blob>>()

  constructor(private base: string, private token: string, private key: CryptoKey) {}

  private async request(method: string, path: string, body?: Bytes) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(`${this.base}/files/${path}`, {
        method, body, headers: { Authorization: `Bearer ${this.token}` }
      }).catch(() => null)
      if (response?.ok) return response
      if (response?.status === 404) throw new Error('This file is no longer on the server.')
      if (attempt === 2 || (response && response.status < 500)) throw new Error('The file transfer failed.')
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)))
    }
  }

  async upload(file: File, progress: (done: number) => void): Promise<SavedFile> {
    const id = randomId()
    const chunks = Math.max(1, Math.ceil(file.size / CHUNK_BYTES))
    for (let i = 0; i < chunks; i++) {
      const data = await file.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES).arrayBuffer()
      await this.request('PUT', `${id}/${i}`, await encryptBytes(this.key, data, chunkContext(id, i, chunks)))
      progress((i + 1) / chunks)
    }
    const saved = { id, name: file.name, type: fileType(file), size: file.size, chunks }
    // A picture needs its type to be drawn, and the file itself may not carry it.
    this.opened.set(id, Promise.resolve(file.slice(0, file.size, saved.type)))
    return saved
  }

  open(file: SavedFile): Promise<Blob> {
    const known = this.opened.get(file.id)
    if (known) return known
    const loading = this.download(file)
    this.opened.set(file.id, loading)
    loading.catch(() => this.opened.delete(file.id))
    return loading
  }

  private async download(file: SavedFile) {
    const parts: Bytes[] = []
    for (let i = 0; i < file.chunks; i++) {
      const data = new Uint8Array(await (await this.request('GET', `${file.id}/${i}`)).arrayBuffer())
      parts.push(await decryptBytes(this.key, data, chunkContext(file.id, i, file.chunks)))
    }
    return new Blob(parts, { type: isPicture(file) ? file.type : 'application/octet-stream' })
  }
}

// ---- larger files, straight to the other computer ----

export type FileSignal =
  | { k: 'file-offer'; id: string; name: string; size: number }
  | { k: 'file-accept'; id: string } | { k: 'file-stop'; id: string }
  | { k: 'file-sdp'; id: string; sdp: RTCSessionDescriptionInit } | { k: 'file-ice'; id: string; c: RTCIceCandidateInit }

export interface Transfer {
  id: string
  name: string
  size: number
  outgoing: boolean
  done: number
  state: 'offered' | 'moving' | 'finished' | 'stopped' | 'failed'
}

const PIECE = 64 * 1024
/** Bytes the sender may be ahead of what the other side has written to disk. */
const WINDOW = 32 * 1024 * 1024
const ACK_EVERY = 1024 * 1024
const CONNECT_MS = 20_000
const ICE: RTCIceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }]

/** One direct transfer. It never uses the relay, so a large file cannot use up the free allowance. */
export class DirectTransfer {
  private pc: RTCPeerConnection | null = null
  private early: RTCIceCandidateInit[] = []
  private saving: string | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private wake: () => void = () => {}

  constructor(
    public info: Transfer, private file: File | null,
    private signal: (s: FileSignal) => void, private changed: (t: Transfer) => void
  ) {
    if (file) signal({ k: 'file-offer', id: info.id, name: info.name, size: info.size })
  }

  private set(change: Partial<Transfer>) {
    this.info = { ...this.info, ...change }
    this.changed(this.info)
  }
  private get over() { return this.info.state !== 'offered' && this.info.state !== 'moving' }

  /** Asks where to save, then tells the sender to begin. */
  async accept() {
    this.saving = await window.tincan.startSaving(this.info.name)
    if (!this.saving) return
    if (this.over) return window.tincan.cancelSaving(this.saving)
    this.set({ state: 'moving' })
    this.expectConnection()
    this.signal({ k: 'file-accept', id: this.info.id })
  }

  stop() {
    if (this.over) return
    this.signal({ k: 'file-stop', id: this.info.id })
    this.end('stopped')
  }

  private end(state: 'finished' | 'stopped' | 'failed') {
    if (this.over) return
    clearTimeout(this.timer)
    this.set({ state })
    this.wake()
    if (this.saving && state !== 'finished') void window.tincan.cancelSaving(this.saving)
    // The last confirmation still has to leave before closing.
    setTimeout(() => this.pc?.close(), 1000)
  }

  private expectConnection() {
    this.timer = setTimeout(() => this.end('failed'), CONNECT_MS)
  }

  async receive(s: FileSignal) {
    if (this.over) return
    if (s.k === 'file-stop') return this.end('stopped')
    if (s.k === 'file-accept' && this.file) {
      this.set({ state: 'moving' })
      this.expectConnection()
      const pc = this.connect()
      const channel = pc.createDataChannel('file')
      channel.binaryType = 'arraybuffer'
      channel.onopen = () => { clearTimeout(this.timer); this.send(channel).catch(() => this.end('failed')) }
      await pc.setLocalDescription()
      this.signal({ k: 'file-sdp', id: this.info.id, sdp: pc.localDescription!.toJSON() })
    }
    if (s.k === 'file-sdp') {
      // Only a transfer the person accepted may connect.
      if (this.info.state !== 'moving') return
      const pc = this.pc ?? this.connect()
      await pc.setRemoteDescription(s.sdp)
      for (const c of this.early.splice(0)) await pc.addIceCandidate(c).catch(() => {})
      if (s.sdp.type === 'offer') {
        await pc.setLocalDescription()
        this.signal({ k: 'file-sdp', id: this.info.id, sdp: pc.localDescription!.toJSON() })
      }
    }
    if (s.k === 'file-ice') {
      if (this.pc?.remoteDescription) await this.pc.addIceCandidate(s.c).catch(() => {})
      else this.early.push(s.c)
    }
  }

  private connect() {
    const pc = (this.pc = new RTCPeerConnection({ iceServers: ICE }))
    pc.onicecandidate = (e) => { if (e.candidate) this.signal({ k: 'file-ice', id: this.info.id, c: e.candidate.toJSON() }) }
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') this.end('failed') }
    pc.ondatachannel = (e) => this.save(e.channel)
    return pc
  }

  private async send(channel: RTCDataChannel) {
    channel.bufferedAmountLowThreshold = 1024 * 1024
    channel.onbufferedamountlow = () => this.wake()
    channel.onclose = () => this.end('failed')
    channel.onmessage = (e) => {
      const done = Number(e.data)
      this.set({ done })
      this.wake()
      if (done >= this.info.size) this.end('finished')
    }
    for (let at = 0; at < this.info.size && !this.over; at += ACK_EVERY) {
      const block = await this.file!.slice(at, at + ACK_EVERY).arrayBuffer()
      while (!this.over && (at - this.info.done > WINDOW || channel.bufferedAmount > 8 * 1024 * 1024)) {
        await new Promise<void>((r) => { this.wake = r })
      }
      for (let p = 0; p < block.byteLength && !this.over; p += PIECE) channel.send(block.slice(p, p + PIECE))
    }
  }

  private save(channel: RTCDataChannel) {
    clearTimeout(this.timer)
    channel.binaryType = 'arraybuffer'
    channel.onclose = () => this.end('failed')
    let received = 0
    let confirmed = 0
    let queue = Promise.resolve()
    channel.onmessage = (e) => {
      const data = e.data as ArrayBuffer
      received += data.byteLength
      if (received > this.info.size) return this.end('failed')
      const upTo = received
      queue = queue.then(async () => {
        if (this.over) return
        await window.tincan.write(this.saving!, data)
        const last = upTo === this.info.size
        if (last) await window.tincan.finishSaving(this.saving!)
        if (last || upTo - confirmed >= ACK_EVERY) {
          confirmed = upTo
          channel.send(String(upTo))
          this.set({ done: upTo })
        }
        if (last) this.end('finished')
      }).catch(() => this.end('failed'))
    }
  }
}
