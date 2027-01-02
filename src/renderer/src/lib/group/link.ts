import type { GroupItem, Roster } from '../../../../../shared/group'
import type { CallMessage } from './call-messages'

export type LinkMessage =
  | { t: 'roster'; roster: Roster }
  /** From the host: who is connected, and the time. */
  | { t: 'online'; ids: string[]; now: number }
  | { t: 'days'; days: [day: number, hash: string][] }
  /** Every item of one day, in parts. `more` announces another part. */
  | { t: 'index'; day: number; ids: [id: string, v: number, sig: string][]; more: boolean }
  | { t: 'items'; items: GroupItem[] }
  | { t: 'have'; ids: [id: string, sig: string][] }
  /** Someone is writing. The host passes it on and fills in who. */
  | { t: 'typing'; id: string }
  | FileMessage
  | CallMessage
export type FileMessage =
  /** `item` is the message that has the file, which shows that it was meant for the group. */
  | { t: 'chunk-get'; n: number; item: string; file: string; i: number }
  /** `wait`: this PC is still loading it. Otherwise it does not have the file. */
  | { t: 'chunk-none'; n: number; wait: boolean }

/** A direct connection between two PCs of a group. Messages arrive complete and in order. */
export interface Link {
  /** Resolves when it was handed over, so that large amounts can be sent piece by piece. */
  send(message: LinkMessage): Promise<void>
  sendPiece(piece: ArrayBuffer): Promise<void>
  on(events: { message(m: unknown): void; piece(p: ArrayBuffer): void; closed(): void }): void
  /** What was sent before still arrives. */
  close(): void
}
/** Makes links. The texts go through the handshake to the other side. */
export interface Rtc {
  offer(): Promise<{ sdp: string; accept(answer: string): Promise<Link>; cancel(): void }>
  answer(offer: string): Promise<{ sdp: string; link: Promise<Link> }>
}
/** The most one message may take, in bytes. */
export const MAX_MESSAGE_BYTES = 256 * 1024

const SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }]
const GATHER_MS = 2000
/** How long to wait for more addresses once a public one is known. An adapter without internet would take all of `GATHER_MS`. */
const MORE_MS = 200
export const CONNECT_MS = 15_000
/** A short break is normal on Wi-Fi. */
export const LOST_MS = 5000
/** Little is handed to the browser at a time, so a picture does not wait behind much of a large file. */
const FULL_BYTES = 1024 * 1024
const LOW_BYTES = 256 * 1024

const open = new Set<RTCPeerConnection>()
// Tells the others at once when Tincan quits. Without it they notice after several seconds.
globalThis.window?.addEventListener('pagehide', () => { for (const pc of open) pc.close() })

export function newConnection() {
  const pc = new RTCPeerConnection({ iceServers: SERVERS })
  open.add(pc)
  return pc
}
export function dropConnection(pc: RTCPeerConnection) {
  open.delete(pc)
  pc.close()
}
/** The description with all addresses, so that one message each way is enough. */
export async function describe(pc: RTCPeerConnection, change?: (sdp: string) => string) {
  if (change) {
    const { type, sdp } = await pc.createOffer()
    await pc.setLocalDescription({ type, sdp: change(sdp!) })
  } else await pc.setLocalDescription()
  await new Promise<void>((done) => {
    const check = () => { if (pc.iceGatheringState === 'complete') done() }
    pc.addEventListener('icegatheringstatechange', check)
    pc.addEventListener('icecandidate', ({ candidate }) => { if (candidate?.type === 'srflx') setTimeout(done, MORE_MS) })
    check()
    setTimeout(done, GATHER_MS)
  })
  return pc.localDescription!.sdp
}

/** Sends in order and waits while the connection is behind. */
class Pipe {
  private line: Promise<void> = Promise.resolve()
  constructor(readonly channel: RTCDataChannel) {
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = LOW_BYTES
  }
  send(data: string | ArrayBuffer) {
    const { channel } = this
    return (this.line = this.line.catch(() => {}).then(async () => {
      if (channel.readyState === 'open' && channel.bufferedAmount > FULL_BYTES) {
        await new Promise<void>((done) => {
          channel.onbufferedamountlow = () => done()
          channel.addEventListener('close', () => done(), { once: true })
        })
      }
      // Throws when the connection is gone.
      channel.send(data as string)
    }))
  }
  get sent() { return this.line.catch(() => {}) }
}

class RtcLink implements Link {
  readonly pc = newConnection()
  // Both sides open the same two, so neither has to be announced.
  private chat = new Pipe(this.pc.createDataChannel('chat', { negotiated: true, id: 1 }))
  private files = new Pipe(this.pc.createDataChannel('files', { negotiated: true, id: 2 }))
  private events: Parameters<Link['on']>[0] | null = null
  private early: (() => void)[] = []
  private over = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private settle!: { ok(link: Link): void; no(error: Error): void }
  readonly ready = new Promise<Link>((ok, no) => { this.settle = { ok, no } })

  constructor() {
    const { pc, chat, files } = this
    this.ready.catch(() => {})
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') this.end()
      if (pc.connectionState === 'disconnected') this.wait(LOST_MS)
      if (pc.connectionState === 'connected' && this.isOpen) clearTimeout(this.timer)
    }
    for (const { channel } of [chat, files]) {
      channel.onclose = () => this.end()
      channel.onopen = () => {
        if (!this.isOpen) return
        clearTimeout(this.timer)
        this.settle.ok(this)
      }
    }
    chat.channel.onmessage = ({ data }) => {
      try {
        if (typeof data !== 'string' || data.length > MAX_MESSAGE_BYTES) throw new Error('bad-message')
        const message: unknown = JSON.parse(data)
        this.give((to) => to.message(message))
      } catch {
        this.end()
      }
    }
    files.channel.onmessage = ({ data }) => { if (data instanceof ArrayBuffer) this.give((to) => to.piece(data)) }
  }

  private get isOpen() { return [this.chat, this.files].every((p) => p.channel.readyState === 'open') }
  private give(run: (to: Parameters<Link['on']>[0]) => void) {
    if (this.events) run(this.events)
    else this.early.push(() => run(this.events!))
  }
  on(events: Parameters<Link['on']>[0]) {
    this.events = events
    for (const run of this.early.splice(0)) run()
  }

  /** Gives up when nothing connects in that time. */
  wait(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.end(), ms)
  }
  end() {
    if (this.over) return
    this.drop()
    this.settle.no(new Error('no-connection'))
    this.give((to) => to.closed())
  }
  private drop() {
    this.over = true
    clearTimeout(this.timer)
    dropConnection(this.pc)
  }

  send(message: LinkMessage) { return this.chat.send(JSON.stringify(message)) }
  sendPiece(piece: ArrayBuffer) { return this.files.send(piece) }
  close() {
    // The other side still gets what was sent, such as the list that removes it.
    void this.chat.sent.then(() => {
      if (this.over) return
      for (const { channel } of [this.chat, this.files]) { channel.onclose = null; channel.close() }
      setTimeout(() => { if (!this.over) this.drop() }, 500)
    })
  }
}

export const webRtc: Rtc = {
  async offer() {
    const link = new RtcLink()
    return {
      sdp: await describe(link.pc),
      cancel: () => link.end(),
      accept: async (sdp) => {
        link.wait(CONNECT_MS)
        await link.pc.setRemoteDescription({ type: 'answer', sdp })
        return link.ready
      }
    }
  },
  async answer(sdp) {
    const link = new RtcLink()
    try {
      await link.pc.setRemoteDescription({ type: 'offer', sdp })
      const answer = await describe(link.pc)
      link.wait(CONNECT_MS)
      return { sdp: answer, link: link.ready }
    } catch (error) {
      link.end()
      throw error
    }
  }
}
