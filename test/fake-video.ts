import type { VideoCarrier } from '../shared/app'
import { LINES } from '../src/renderer/src/lib/group/call-messages'
import type { Sending, VideoLink, VideoRtc } from '../src/renderer/src/lib/group/video'

/** A stream that knows where its picture comes from. */
interface FakeStream { from(): string | null; stopped: boolean; getTracks(): { stop(): void }[] }
const fake = (from: () => string | null) => {
  const s: FakeStream = { from, stopped: false, getTracks: () => [{ stop: () => { s.stopped = true } }] }
  return s as unknown as MediaStream
}
export const stream = (name: string) => fake(() => name)
export const who = (s: MediaStream | null) => (s as unknown as FakeStream | null)?.from() ?? null
export const stopped = (s: MediaStream) => (s as unknown as FakeStream).stopped

class End implements VideoLink {
  open = true
  sent: Sending | null = null
  room: Room | null = null
  id = ''
  cameras: MediaStream[] = Array.from({ length: LINES }, (_, n) => fake(() => this.get(this.room?.lines.get(this.id)?.[n] ?? null, 'camera')))
  screen = fake(() => this.get(this.room?.sharing ?? null, 'screen'))
  private gone = () => {}
  constructor(readonly online: () => boolean) {}
  private get(from: string | null, what: 'camera' | 'screen'): string | null {
    const other = from === null || from === this.id ? undefined : this.room?.ends.get(from)
    return this.open && other?.open ? who(other.sent?.[what] ?? null) : null
  }
  send(what: Sending) { this.sent = what }
  async measure() { return { width: 0, height: 0, fps: 0 } }
  lost(then: () => void) { this.gone = then }
  close() { this.open = false }
  fail() {
    if (!this.open) return
    this.open = false
    this.gone()
  }
}
interface Room { ends: Map<string, End>; lines: Map<string, (string | null)[]>; sharing: string | null }

const offers = new Map<string, End>()
let ids = 0

/** One PC's video: its own connection, and the program that passes video on when it is the host. */
export class FakeVideo implements VideoRtc, VideoCarrier {
  ends: End[] = []
  rooms = new Map<string, Room>()
  /** The program cannot start. */
  blocked = false
  joins = 0
  constructor(private online: () => boolean) {}
  get open() { return this.ends.filter((e) => e.open).length }
  get sent() { return this.ends.findLast((e) => e.open)?.sent ?? null }

  async offer() {
    const end = new End(this.online), sdp = `video offer ${++ids}`
    this.ends.push(end)
    offers.set(sdp, end)
    return {
      sdp, cancel: () => end.close(),
      accept: async (): Promise<VideoLink> => {
        await new Promise((r) => setTimeout(r, 2))
        if (!end.open || !end.room || !this.online()) throw new Error('not connected')
        return end
      }
    }
  }

  private room(name: string) {
    let room = this.rooms.get(name)
    if (!room) this.rooms.set(name, (room = { ends: new Map(), lines: new Map(), sharing: null }))
    return room
  }
  async join(name: string, id: string, sdp: string) {
    this.joins++
    if (this.blocked) throw new Error('blocked')
    const end = offers.get(sdp)!, room = this.room(name)
    room.ends.get(id)?.fail()
    room.ends.set(id, end)
    Object.assign(end, { room, id })
    return `answer to ${sdp}`
  }
  async lines(name: string, id: string, lines: (string | null)[]) { this.room(name).lines.set(id, [...lines]) }
  async screen(name: string, id: string | null) { this.room(name).sharing = id }
  async leave(name: string, id: string) {
    const room = this.room(name)
    room.ends.get(id)?.fail()
    room.ends.delete(id)
    room.lines.delete(id)
  }
  async close(name: string) { this.crash(name); this.rooms.delete(name) }
  /** Every connection ends, and the next join starts it again with the same lines. */
  crash(name = 'g') { for (const end of this.rooms.get(name)?.ends.values() ?? []) end.fail() }
  onLimited() { return () => {} }
}
