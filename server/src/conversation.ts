import { DurableObject } from 'cloudflare:workers'
import type { Meeting } from './meeting'
import {
  CHUNK_BYTES, CHUNK_OVERHEAD, FILE_BUDGET_BYTES, HISTORY_PAGE, MAX_BODY_CHARS,
  MAX_FILE_CHUNKS, MAX_SIGNAL_CHARS, RELAY_BUDGET_BYTES, otherMember, profileId, reactionId,
  type ClientMessage, type Item, type MemberId, type ServerMessage
} from '../../shared/protocol'

export interface Env {
  CONVERSATION: DurableObjectNamespace<Conversation>
  MEETING: DurableObjectNamespace<Meeting>
  /** "off" switches groups off for everyone and leaves two-person chats on. */
  GROUPS?: string
  LIMIT?: RateLimit
  SETUP_KEY: string
  TURN_KEY_ID?: string
  TURN_KEY_TOKEN?: string
  /** Lower limits for tests. */
  FILE_BUDGET?: string
  RELAY_BUDGET?: string
}

const SCHEMA = `
  CREATE TABLE room (token_hash TEXT NOT NULL, seq INTEGER NOT NULL);
  CREATE TABLE members (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL);
  CREATE TABLE items (
    n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL,
    target TEXT, at INTEGER NOT NULL, edited_at INTEGER, seq INTEGER NOT NULL, body TEXT NOT NULL);
  CREATE INDEX items_seq ON items (seq);
  CREATE INDEX items_target ON items (target);
  CREATE TABLE files (id TEXT PRIMARY KEY, author TEXT NOT NULL, chunks INTEGER NOT NULL, bytes INTEGER NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE chunks (file TEXT NOT NULL, i INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (file, i));
  CREATE TABLE relay (month TEXT PRIMARY KEY, bytes INTEGER NOT NULL);
`
const COLUMNS = 'id, kind, author, target, at, edited_at AS editedAt, seq, body'
const ID = /^[A-Za-z0-9_-]{8,64}$/
const RELAY_TTL_SECONDS = 4 * 60 * 60

const fail = (status: number, error: string, extra = {}) => Response.json({ error, ...extra }, { status })
const bearer = (r: Request) => r.headers.get('Authorization')?.replace(/^Bearer /, '') ?? ''

async function hash(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export class Conversation extends DurableObject<Env> {
  private sql = this.ctx.storage.sql

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  private rows<T>(query: string, ...values: unknown[]) {
    return this.sql.exec(query, ...(values as SqlStorageValue[])).toArray() as T[]
  }

  private exists() {
    return this.rows(`SELECT 1 FROM sqlite_master WHERE name = 'room'`).length > 0
  }

  private async member(token: string): Promise<MemberId | null> {
    if (!token) return null
    return this.rows<{ id: MemberId }>('SELECT id FROM members WHERE token_hash = ?', await hash(token))[0]?.id ?? null
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname.split('/').slice(3)
    if (request.method === 'POST' && path.length === 0) return this.create(request)
    if (!this.exists()) return fail(404, 'no-conversation')
    if (request.method === 'POST' && path[0] === 'join') return this.join(request)

    if (path[0] === 'ws') return this.openSocket(request)
    const me = await this.member(bearer(request))
    if (!me) return fail(401, 'not-a-member')
    if (path[0] === 'ice') return this.ice()
    if (path[0] === 'files' && ID.test(path[1] ?? '')) {
      const index = Number(path[2])
      if (!Number.isInteger(index) || index < 0 || index >= MAX_FILE_CHUNKS) return fail(413, 'too-big')
      return request.method === 'PUT'
        ? this.saveChunk(request, me, path[1], index)
        : this.readChunk(path[1], index)
    }
    return fail(404, 'not-found')
  }

  private async create(request: Request) {
    const { roomToken } = await request.json<{ roomToken: string }>()
    if (typeof roomToken !== 'string' || roomToken.length < 32) return fail(400, 'bad-request')
    const tokenHash = await hash(roomToken)
    if (this.exists()) return fail(409, 'exists')
    this.sql.exec(SCHEMA)
    this.sql.exec('INSERT INTO room VALUES (?, 0)', tokenHash)
    return Response.json({})
  }

  /** Takes a free place, or with `replace` takes back a place after a reinstall. */
  private async join(request: Request) {
    const body = await request.json<{ roomToken: string; memberToken: string; replace?: MemberId }>()
    if (typeof body.memberToken !== 'string' || body.memberToken.length < 32) return fail(400, 'bad-request')
    const [roomHash, memberHash] = [await hash(String(body.roomToken)), await hash(body.memberToken)]
    if (this.rows<{ token_hash: string }>('SELECT token_hash FROM room')[0].token_hash !== roomHash) {
      return fail(401, 'wrong-code')
    }
    const taken = this.rows<{ id: MemberId }>('SELECT id FROM members').map((m) => m.id)
    const place = body.replace && taken.includes(body.replace)
      ? body.replace
      : (['a', 'b'] as const).find((id) => !taken.includes(id))
    if (!place) {
      return fail(409, 'full', { profiles: this.rows<Item>(`SELECT ${COLUMNS} FROM items WHERE kind = 'profile'`) })
    }
    this.sql.exec('INSERT OR REPLACE INTO members VALUES (?, ?)', place, memberHash)
    this.closeSockets(place)
    return Response.json({ you: place })
  }

  // ---- live connection ----

  private async openSocket(request: Request) {
    // Browsers cannot set headers on a WebSocket, so the token travels as a subprotocol.
    const [name, token] = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map((s) => s.trim())
    const me = name === 'tincan' ? await this.member(token ?? '') : null
    if (!me) return fail(401, 'not-a-member')
    if (request.headers.get('Upgrade') !== 'websocket') return fail(426, 'websocket-only')

    this.closeSockets(me)
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server, [me])
    server.serializeAttachment(me)
    this.send(server, { t: 'hello', you: me, online: this.online(otherMember(me)), seq: this.seq() })
    this.sendTo(otherMember(me), { t: 'presence', online: true })
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'tincan' } })
  }

  private sockets(member: MemberId) {
    return this.ctx.getWebSockets(member).filter((ws) => ws.readyState === WebSocket.OPEN)
  }
  private online(member: MemberId) { return this.sockets(member).length > 0 }
  private send(ws: WebSocket, message: ServerMessage) { ws.send(JSON.stringify(message)) }
  private sendTo(member: MemberId, message: ServerMessage) {
    for (const ws of this.sockets(member)) this.send(ws, message)
  }
  private closeSockets(member: MemberId) {
    for (const ws of this.sockets(member)) {
      this.send(ws, { t: 'replaced' })
      ws.close(4001, 'Connected somewhere else')
    }
  }

  webSocketClose(ws: WebSocket, code: number) {
    // Completes the closing handshake. Codes such as 1006 may not be sent back.
    try { ws.close(code) } catch { ws.close() }
    this.left(ws)
  }
  webSocketError(ws: WebSocket) { this.left(ws) }
  private left(ws: WebSocket) {
    const me = ws.deserializeAttachment() as MemberId
    const others = this.sockets(me).filter((s) => s !== ws)
    if (others.length === 0) this.sendTo(otherMember(me), { t: 'presence', online: false })
  }

  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== 'string' || raw.length > MAX_SIGNAL_CHARS + 1024) return ws.close(1009, 'Too big')
    const me = ws.deserializeAttachment() as MemberId
    let message: ClientMessage
    try { message = JSON.parse(raw) } catch { return ws.close(1007, 'Not JSON') }

    switch (message.t) {
      case 'put': return this.put(ws, me, message)
      case 'sync': {
        const items = this.rows<Item>(`SELECT ${COLUMNS} FROM items WHERE seq > ? ORDER BY seq`, Number(message.since) || 0)
        return this.send(ws, { t: 'items', items, reason: 'sync' })
      }
      case 'history': return this.history(ws, Number(message.before) || Number.MAX_SAFE_INTEGER)
      case 'signal': {
        if (typeof message.body !== 'string') return
        return this.sendTo(otherMember(me), { t: 'signal', from: me, body: message.body })
      }
      case 'relay-usage': {
        if (!(message.bytes > 0)) return
        this.sql.exec(
          'INSERT INTO relay VALUES (?1, ?2) ON CONFLICT (month) DO UPDATE SET bytes = bytes + ?2',
          this.month(), Math.round(message.bytes)
        )
      }
    }
  }

  // ---- messages, edits, reactions ----

  private seq() { return this.rows<{ seq: number }>('SELECT seq FROM room')[0].seq }

  private put(ws: WebSocket, me: MemberId, m: Extract<ClientMessage, { t: 'put' }>) {
    const refuse = (error: string) => this.send(ws, { t: 'refused', id: String(m.id), error })
    if (typeof m.body !== 'string' || m.body.length > MAX_BODY_CHARS) return refuse('too-long')

    let id = m.id
    let target: string | null = null
    if (m.kind === 'react') {
      target = String(m.target)
      if (!this.rows(`SELECT 1 FROM items WHERE id = ? AND kind = 'msg'`, target).length) return refuse('no-message')
      id = reactionId(target, me)
    } else if (m.kind === 'profile') {
      id = profileId(me)
    } else if (m.kind !== 'msg' || typeof id !== 'string' || !ID.test(id)) {
      return refuse('bad-request')
    }

    const old = this.rows<Item>(`SELECT ${COLUMNS} FROM items WHERE id = ?`, id)[0]
    if (old && old.author !== me) return refuse('not-yours')
    // A message resent after a lost connection is the same put again, not an edit.
    if (old && old.body === m.body) return this.send(ws, { t: 'items', items: [old], reason: 'put' })

    // Strictly increasing, so paging by time never skips a message.
    const last = this.rows<{ at: number }>('SELECT COALESCE(MAX(at), 0) AS at FROM items')[0].at
    const now = Math.max(Date.now(), last + 1)
    const seq = this.seq() + 1
    this.sql.exec('UPDATE room SET seq = ?', seq)
    if (old) this.sql.exec('UPDATE items SET body = ?, edited_at = ?, seq = ? WHERE id = ?', m.body, now, seq, id)
    else {
      this.sql.exec(
        'INSERT INTO items (id, kind, author, target, at, seq, body) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, m.kind, me, target, now, seq, m.body
      )
    }
    const item = this.rows<Item>(`SELECT ${COLUMNS} FROM items WHERE id = ?`, id)[0]
    for (const member of ['a', 'b'] as const) this.sendTo(member, { t: 'items', items: [item], reason: 'put' })
  }

  /** One page of messages older than `before` (a message's `at`), with their reactions. */
  private history(ws: WebSocket, before: number) {
    const page = this.rows<Item>(
      `SELECT ${COLUMNS} FROM items WHERE kind = 'msg' AND at < ? ORDER BY at DESC, n DESC LIMIT ?`, before, HISTORY_PAGE
    )
    const reactions = page.flatMap((m) => this.rows<Item>(`SELECT ${COLUMNS} FROM items WHERE target = ?`, m.id))
    const profiles = this.rows<Item>(`SELECT ${COLUMNS} FROM items WHERE kind = 'profile'`)
    this.send(ws, {
      t: 'items', reason: 'history', more: page.length === HISTORY_PAGE, items: [...profiles, ...page, ...reactions]
    })
  }

  // ---- files ----

  private async saveChunk(request: Request, me: MemberId, file: string, index: number) {
    if (Number(request.headers.get('Content-Length')) > CHUNK_BYTES + CHUNK_OVERHEAD) return fail(413, 'too-big')
    const data = await request.arrayBuffer()
    if (data.byteLength > CHUNK_BYTES + CHUNK_OVERHEAD) return fail(413, 'too-big')

    const owner = this.rows<{ author: MemberId }>('SELECT author FROM files WHERE id = ?', file)[0]
    if (owner && owner.author !== me) return fail(403, 'not-yours')
    if (this.rows('SELECT 1 FROM chunks WHERE file = ? AND i = ?', file, index).length) return Response.json({})

    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT OR IGNORE INTO files VALUES (?, ?, 0, 0, ?)', file, me, Date.now())
      this.makeRoom(data.byteLength, file)
      this.sql.exec('INSERT INTO chunks VALUES (?, ?, ?)', file, index, data)
      this.sql.exec('UPDATE files SET chunks = chunks + 1, bytes = bytes + ? WHERE id = ?', data.byteLength, file)
    })
    return Response.json({})
  }

  /** Drops the oldest files until `bytes` more fit in the budget. Messages are never dropped. */
  private makeRoom(bytes: number, keep: string) {
    const budget = Number(this.env.FILE_BUDGET ?? FILE_BUDGET_BYTES)
    let used = this.rows<{ used: number }>('SELECT COALESCE(SUM(bytes), 0) AS used FROM files')[0].used
    for (const old of this.rows<{ id: string; bytes: number }>('SELECT id, bytes FROM files WHERE id != ? ORDER BY at', keep)) {
      if (used + bytes <= budget) return
      this.sql.exec('DELETE FROM chunks WHERE file = ?', old.id)
      this.sql.exec('DELETE FROM files WHERE id = ?', old.id)
      used -= old.bytes
    }
  }

  private readChunk(file: string, index: number) {
    const chunk = this.rows<{ data: ArrayBuffer }>('SELECT data FROM chunks WHERE file = ? AND i = ?', file, index)[0]
    return chunk ? new Response(chunk.data) : fail(404, 'file-gone')
  }

  // ---- call relay ----

  private month() { return new Date().toISOString().slice(0, 7) }

  private async ice() {
    const servers: unknown[] = [{ urls: 'stun:stun.cloudflare.com:3478' }]
    // shortcut: the budget is counted per conversation, count it per account if this server ever hosts several.
    const used = this.rows<{ bytes: number }>('SELECT bytes FROM relay WHERE month = ?', this.month())[0]?.bytes ?? 0
    const relay = !!this.env.TURN_KEY_ID && !!this.env.TURN_KEY_TOKEN
      && used < Number(this.env.RELAY_BUDGET ?? RELAY_BUDGET_BYTES)
    if (relay) {
      const response = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${this.env.TURN_KEY_ID}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.env.TURN_KEY_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl: RELAY_TTL_SECONDS })
        }
      )
      if (response.ok) servers.push(...(await response.json<{ iceServers: unknown[] }>()).iceServers)
    }
    return Response.json({ iceServers: servers })
  }
}
