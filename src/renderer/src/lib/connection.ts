import type { ClientMessage, Item, MemberId, ServerMessage } from '../../../../shared/protocol'

export type Put = Extract<ClientMessage, { t: 'put' }>

type Page = Extract<ServerMessage, { t: 'items' }>

export interface ConnectionEvents {
  status(connected: boolean): void
  hello(message: Extract<ServerMessage, { t: 'hello' }>, first: boolean): void
  /** What is new, and the newest page of the history once. */
  items(message: Page): void
  refused(id: string, error: string): void
  presence(online: boolean): void
  signal(from: MemberId, body: string): void
  replaced(): void
}

const PING_MS = 20_000
const RETRY_MS = [500, 1000, 2000, 5000, 10_000]

/** Keeps one live connection to the server, and resends unconfirmed items after a drop. */
export class Connection {
  private ws: WebSocket | null = null
  private outbox = new Map<string, Put>()
  private seq: number | null = null
  private attempts = 0
  private timers: ReturnType<typeof setTimeout>[] = []
  private answered = true
  private loaded = false
  /** Who waits for a page of the history. The server answers in order. */
  private asked: ((page: Page | null) => void)[] = []
  private closed = false

  constructor(
    private server: string, private conversation: string, private token: string, private events: ConnectionEvents
  ) {}

  open() {
    if (this.closed) return
    const address = `${this.server.replace(/^http/, 'ws')}/c/${this.conversation}/ws`
    const ws = (this.ws = new WebSocket(address, ['tincan', this.token]))
    ws.onmessage = (e) => { if (ws === this.ws) this.receive(e.data) }
    ws.onclose = () => { if (ws === this.ws) this.dropped() }
  }

  close() {
    this.closed = true
    this.clearTimers()
    this.ws?.close()
  }

  /** Tries again now, for example after the computer wakes up. */
  retryNow() {
    if (this.closed || this.ws?.readyState === WebSocket.OPEN) return
    this.clearTimers()
    // A half-open socket that connects later would push out the new one.
    const old = this.ws
    this.ws = null
    this.noPages()
    old?.close()
    this.open()
  }

  put(item: Put) {
    this.outbox.set(item.id, item)
    this.send(item)
  }
  signal(body: string) { return this.send({ t: 'signal', body }) }
  /** The page before that time, from the end with 0. Null when the connection is lost. */
  history(before: number) {
    return new Promise<Page | null>((ok) => {
      if (this.send({ t: 'history', before })) this.asked.push(ok)
      else ok(null)
    })
  }
  private noPages() { for (const ok of this.asked.splice(0)) ok(null) }
  relayUsage(bytes: number) { this.send({ t: 'relay-usage', bytes }) }

  private send(message: ClientMessage) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(message))
    return true
  }

  private receive(raw: string) {
    this.answered = true
    if (raw === 'pong') return
    const message: ServerMessage = JSON.parse(raw)
    switch (message.t) {
      case 'hello': {
        const first = this.seq === null
        this.attempts = 0
        this.events.status(true)
        this.events.hello(message, first)
        if (this.loaded) this.send({ t: 'sync', since: this.seq! })
        else void this.history(0).then((page) => {
          if (!page) return
          this.loaded = true
          this.events.items(page)
        })
        this.seq ??= message.seq
        // The same ciphertext is sent again, so the server can tell a resend from an edit.
        for (const item of this.outbox.values()) this.send(item)
        this.ping()
        return
      }
      case 'items':
        for (const item of message.items) this.confirmed(item)
        return message.reason === 'history' ? this.asked.shift()?.(message) : this.events.items(message)
      case 'refused':
        this.outbox.delete(message.id)
        return this.events.refused(message.id, message.error)
      case 'presence': return this.events.presence(message.online)
      case 'signal': return this.events.signal(message.from, message.body)
      case 'replaced':
        this.close()
        return this.events.replaced()
    }
  }

  private confirmed(item: Item) {
    if (this.seq !== null) this.seq = Math.max(this.seq, item.seq)
    // A newer edit may already be waiting under the same id.
    if (this.outbox.get(item.id)?.body === item.body) this.outbox.delete(item.id)
  }

  private ping() {
    this.timers.push(setTimeout(() => {
      if (!this.answered) return this.dropped()
      this.answered = false
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('ping')
      this.ping()
    }, PING_MS))
  }

  private dropped() {
    const ws = this.ws
    this.ws = null
    ws?.close()
    this.noPages()
    this.clearTimers()
    this.answered = true
    this.events.status(false)
    if (this.closed) return
    this.timers.push(setTimeout(() => this.open(), RETRY_MS[Math.min(this.attempts++, RETRY_MS.length - 1)]))
  }

  private clearTimers() {
    this.timers.forEach(clearTimeout)
    this.timers = []
  }
}
