import { DurableObject } from 'cloudflare:workers'
import { MAX_MEETING_CHARS, MEETING_CLOSED, MEETING_PING_MS, type FromMeeting, type ToMeeting } from '../../shared/group'
import type { Env } from './conversation'

/** Six members, and room for connections that were cut off and are not noticed yet. */
const MAX_CONNECTIONS = 16
/** A host that missed two pings lost its power or its network. */
const GONE_MS = 2 * MEETING_PING_MS + 60_000

interface Peer { id: number; host: boolean; since: number }

/** Passes messages between the PCs of one group until they are connected. It cannot read them and stores nothing. */
export class Meeting extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  async fetch(request: Request) {
    const host = new URL(request.url).searchParams.get('as') === 'host'
    const now = Date.now()
    for (const ws of this.open()) {
      const seen = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? this.peer(ws).since
      if (now - seen > GONE_MS) ws.close(1001, 'No sign of life')
    }
    const others = this.open()
    if (others.length >= MAX_CONNECTIONS) return closedWith(MEETING_CLOSED.full)

    const { 0: client, 1: server } = new WebSocketPair()
    const me: Peer = { id: crypto.getRandomValues(new Uint32Array(1))[0], host, since: now }
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment(me)
    this.send(server, { t: 'you', id: me.id, hosts: this.hosts(others), now })
    if (host) this.tellHosts()
    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== 'string') return
    if (raw.length > MAX_MEETING_CHARS) return ws.close(MEETING_CLOSED.tooLong, 'Too long')
    let message: ToMeeting
    try { message = JSON.parse(raw) } catch { return }
    if (message?.t !== 'to' || typeof message.body !== 'string') return
    const me = this.peer(ws)
    const target = this.open().find((other) => this.peer(other).id === message.to)
    // Guests only ever talk to hosts.
    if (target && target !== ws && (me.host || this.peer(target).host)) this.send(target, { t: 'from', from: me.id, body: message.body })
  }

  webSocketClose(ws: WebSocket, code: number) {
    // Completes the closing handshake. Codes such as 1006 may not be sent back.
    try { ws.close(code) } catch { ws.close() }
    if (this.peer(ws).host) this.tellHosts(ws)
  }
  webSocketError(ws: WebSocket) {
    if (this.peer(ws).host) this.tellHosts(ws)
  }

  private open() { return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN) }
  private peer(ws: WebSocket): Peer { return ws.deserializeAttachment() }
  private send(ws: WebSocket, message: FromMeeting) { ws.send(JSON.stringify(message)) }
  private hosts(sockets: WebSocket[]) { return sockets.map((ws) => this.peer(ws)).filter((p) => p.host).map((p) => p.id) }

  /** Everyone hears who hosts. Nobody is told about themselves. */
  private tellHosts(gone?: WebSocket) {
    const sockets = this.open().filter((ws) => ws !== gone)
    const hosts = this.hosts(sockets)
    for (const ws of sockets) {
      const { id } = this.peer(ws)
      if (hosts.length !== 1 || hosts[0] !== id) this.send(ws, { t: 'hosts', hosts: hosts.filter((h) => h !== id) })
    }
  }
}

/** A browser cannot read why a WebSocket was refused, so it is opened and closed with the reason. */
export function closedWith(code: number) {
  const { 0: client, 1: server } = new WebSocketPair()
  server.accept()
  server.close(code)
  return new Response(null, { status: 101, webSocket: client })
}
