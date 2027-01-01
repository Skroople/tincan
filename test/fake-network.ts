import type { Link, Rtc } from '../src/renderer/src/lib/group/link'
import type { MeetingEvents, OpenMeeting } from '../src/renderer/src/lib/group/meeting'

interface Socket { id: number; host: boolean; group: string; pc: FakePc; events: MeetingEvents; open: boolean }

/** A meeting point and direct connections in memory, with the same rules as the real ones. */
export class FakeNetwork {
  sockets: Socket[] = []
  largest = 0
  /** Everything that went through the meeting point. */
  met = 0
  /** How many bytes one connection carries in a millisecond. */
  rate = Infinity
  pieces = 0
  private ids = 0
  calls = new Map<string, { pc: FakePc; connect(other: End): void }>()

  pc = (clock = 0) => new FakePc(this, clock)
  nextId = () => ++this.ids
  group = (group: string) => this.sockets.filter((s) => s.open && s.group === group)
  tellHosts(group: string) {
    const all = this.group(group), hosts = all.filter((s) => s.host).map((s) => s.id)
    for (const s of all) later(s, () => s.events.hosts(hosts.filter((h) => h !== s.id)))
  }
}
const later = (s: Socket, run: () => void) => setTimeout(() => { if (s.open) run() }, 1)

class End implements Link {
  other!: End
  open = true
  private events: Parameters<Link['on']>[0] | null = null
  private early: (() => void)[] = []
  constructor(readonly pc: FakePc, private net: FakeNetwork) { pc.ends.add(this) }
  private give(run: () => void) { if (this.events) run(); else this.early.push(run) }
  on(events: Parameters<Link['on']>[0]) { this.events = events; for (const run of this.early.splice(0)) run() }
  private async carry(bytes: number, run: (to: End) => void) {
    this.net.largest = Math.max(this.net.largest, bytes)
    if (bytes > 256 * 1024) throw new Error('message too large')
    const arrives = this.open && this.pc.online && this.other.pc.online
    await new Promise((r) => setTimeout(r, 0))
    if (arrives && this.pc.online && this.other.pc.online) run(this.other)
  }
  send(message: unknown) {
    const text = JSON.stringify(message)
    return this.carry(Buffer.byteLength(text), (to) => to.give(() => to.events!.message(JSON.parse(text))))
  }
  private road: Promise<unknown> = Promise.resolve()
  async sendPiece(piece: ArrayBuffer) {
    const copy = piece.slice(0)
    this.net.pieces++
    if (this.net.rate !== Infinity) {
      await (this.road = this.road.then(() => new Promise((r) => setTimeout(r, copy.byteLength / this.net.rate))))
    }
    return this.carry(copy.byteLength, (to) => to.give(() => to.events!.piece(copy)))
  }
  close() {
    if (!this.open) return
    this.open = false
    this.pc.ends.delete(this)
    setTimeout(() => this.other.lost(), 2)
  }
  lost() {
    if (!this.open) return
    this.open = false
    this.pc.ends.delete(this)
    this.give(() => this.events!.closed())
  }
}

export class FakePc {
  online = true
  ends = new Set<End>()
  private waiting = new Set<() => void>()
  constructor(private net: FakeNetwork, public clock: number) {}
  now = () => Date.now() + this.clock

  /** The network cable is pulled: nobody hears a goodbye. */
  cut() {
    this.online = false
    for (const s of this.net.sockets.filter((x) => x.pc === this && x.open)) {
      s.open = false
      setTimeout(() => s.events.closed('lost'), 1)
      if (s.host) this.net.tellHosts(s.group)
    }
    for (const end of [...this.ends]) setTimeout(() => { end.lost(); end.other.lost() }, 20)
  }
  reconnect() {
    this.online = true
    for (const run of [...this.waiting]) run()
  }

  meeting: OpenMeeting = (code, as, events) => {
    let socket: Socket | null = null
    const connect = () => {
      if (!this.online) return
      this.waiting.delete(connect)
      const others = this.net.group(code.group)
      const s: Socket = (socket = { id: this.net.nextId(), host: as === 'host', group: code.group, pc: this, events, open: true })
      this.net.sockets.push(s)
      later(s, () => events.open(others.filter((o) => o.host).map((o) => o.id), Date.now() - this.now()))
      if (s.host) this.net.tellHosts(code.group)
    }
    this.waiting.add(connect)
    connect()
    const again = () => { if (!socket?.open) connect() }
    this.waiting.add(again)
    return {
      send: (to, body) => {
        const from = socket
        const target = this.net.group(code.group).find((s) => s.id === to)
        this.net.met++
        if (from?.open && target && (from.host || target.host)) later(target, () => target.events.message(from.id, body))
      },
      close: () => {
        this.waiting.delete(connect)
        this.waiting.delete(again)
        if (!socket?.open) return
        socket.open = false
        if (socket.host) this.net.tellHosts(code.group)
      }
    }
  }

  rtc: Rtc = {
    offer: async () => {
      const sdp = `offer ${this.net.nextId()}`
      const mine = new End(this, this.net)
      let connected: (link: Link) => void, failed: (e: Error) => void
      const link = new Promise<Link>((ok, no) => { connected = ok; failed = no })
      link.catch(() => {})
      this.net.calls.set(sdp, { pc: this, connect: (other) => { mine.other = other; other.other = mine } })
      return {
        sdp, cancel: () => { this.net.calls.delete(sdp) },
        accept: async (answer) => {
          const back = this.net.calls.get(answer)
          if (this.online && back?.pc.online) { back.connect(mine); connected(mine) } else failed(new Error('no connection'))
          return link
        }
      }
    },
    answer: async (offer) => {
      const call = this.net.calls.get(offer)
      if (!call) throw new Error('unknown offer')
      const mine = new End(this, this.net)
      call.connect(mine)
      const sdp = `answer ${this.net.nextId()}`
      const link = new Promise<Link>((ok) => this.net.calls.set(sdp, { pc: this, connect: () => ok(mine) }))
      return { sdp, link }
    }
  }
}
