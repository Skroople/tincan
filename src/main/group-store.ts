import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { mkdir, open, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_SPACE, MAX_GROUP_FILE_BYTES, type GroupItem, type GroupRecord, type GroupStorage } from '../../shared/group'
import { CHUNK_BYTES } from '../../shared/protocol'

const ID = /^[A-Za-z0-9_-]{22}$/
const DAY_MS = 86_400_000
/** What encryption adds: 12 bytes at the front, 16 at the end. */
const SEAL_BYTES = 28
const KEY_CHECK = 'tincan'

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, record BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS items (
    grp TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL, target TEXT, at INTEGER NOT NULL,
    v INTEGER NOT NULL, sig TEXT NOT NULL, sent INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY (grp, id)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS items_at ON items (grp, kind, at);
  CREATE INDEX IF NOT EXISTS items_target ON items (grp, target);
  CREATE TABLE IF NOT EXISTS files (
    n INTEGER PRIMARY KEY AUTOINCREMENT, grp TEXT NOT NULL, id TEXT NOT NULL, size INTEGER NOT NULL, done INTEGER NOT NULL,
    UNIQUE (grp, id));
`

type Row = Omit<GroupItem, 'body'> & { body: Uint8Array }
const FIELDS = 'id, kind, author, target, at, v, sig, body'

export class GroupStore implements GroupStorage {
  private db: DatabaseSync
  private files: string
  /** Files that are being written, with the chunks that arrived. */
  private writing = new Map<string, { size: number; chunks: Set<number> }>()

  constructor(private dir: string, private key: Buffer) {
    mkdirSync(dir, { recursive: true })
    this.files = join(dir, 'group-files')
    this.db = this.openDatabase()
    for (const { grp, id } of this.rows<{ grp: string; id: string }>('SELECT grp, id FROM files WHERE done = 0')) {
      rmSync(this.path(grp, id), { force: true })
    }
    this.run('DELETE FROM files WHERE done = 0')
  }

  close() { if (this.db.isOpen) this.db.close() }

  private openDatabase(): DatabaseSync {
    const path = join(this.dir, 'groups.db')
    let db: DatabaseSync | null = null
    try {
      db = new DatabaseSync(path)
      db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; ${SCHEMA}`)
      const check = db.prepare(`SELECT value FROM settings WHERE name = 'key'`).get() as { value: Uint8Array } | undefined
      if (check) this.unseal(check.value, 'key')
      else db.prepare(`INSERT INTO settings VALUES ('key', ?)`).run(this.seal(KEY_CHECK, 'key'))
      return db
    } catch (error) {
      // Damaged, or made with a key this system no longer has. It stays beside the new one, in case the key comes back.
      if (db?.isOpen) db.close()
      if (!existsSync(path)) throw error
      const suffix = `.${Date.now()}.old`
      for (const name of ['groups.db', 'groups.db-wal', 'groups.db-shm', 'group-files']) {
        if (existsSync(join(this.dir, name))) renameSync(join(this.dir, name), join(this.dir, name + suffix))
      }
      return this.openDatabase()
    }
  }

  private rows<T>(query: string, ...values: (string | number)[]) { return this.db.prepare(query).all(...values) as T[] }
  private run(query: string, ...values: (string | number | Uint8Array)[]) { this.db.prepare(query).run(...values) }
  private transaction<T>(work: () => T) {
    this.db.exec('BEGIN')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** `place` is checked when opening, so nothing can be moved to another row or file. */
  private seal(data: string | Uint8Array, place: string) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv).setAAD(Buffer.from(place))
    return Buffer.concat([iv, typeof data === 'string' ? cipher.update(data, 'utf8') : cipher.update(data), cipher.final(), cipher.getAuthTag()])
  }
  private unseal(data: Uint8Array, place: string) {
    const opener = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12), { authTagLength: 16 })
    opener.setAAD(Buffer.from(place)).setAuthTag(data.subarray(data.length - 16))
    return Buffer.concat([opener.update(data.subarray(12, data.length - 16)), opener.final()])
  }

  // ---- groups ----

  async list() {
    return this.rows<{ id: string; record: Uint8Array }>('SELECT id, record FROM groups ORDER BY rowid').flatMap(({ id, record }) => {
      try { return [JSON.parse(this.unseal(record, `group:${id}`).toString()) as GroupRecord] } catch { return [] }
    })
  }
  async save(record: GroupRecord) {
    const { group } = record.code
    checkId(group)
    this.run('INSERT INTO groups VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET record = excluded.record',
      group, this.seal(JSON.stringify(record), `group:${group}`))
  }
  async leave(group: string) {
    checkId(group)
    this.transaction(() => {
      this.run('DELETE FROM groups WHERE id = ?', group)
      for (const table of ['items', 'files']) this.run(`DELETE FROM ${table} WHERE grp = ?`, group)
    })
    for (const name of this.writing.keys()) if (name.startsWith(group)) this.writing.delete(name)
    await rm(join(this.files, group), { recursive: true, force: true, maxRetries: 5 })
  }

  // ---- messages ----

  private open(group: string, rows: Row[]): GroupItem[] {
    return rows.flatMap((row) => {
      try { return [{ ...row, body: this.unseal(row.body, `item:${group}:${row.id}`).toString() }] } catch {
        // Damaged on the disk. Without the entry it comes again from the others.
        this.run('DELETE FROM items WHERE grp = ? AND id = ?', group, row.id)
        return []
      }
    })
  }

  async put(group: string, items: GroupItem[], sent: boolean) {
    const find = this.db.prepare('SELECT v, sig FROM items WHERE grp = ? AND id = ?')
    const insert = this.db.prepare('INSERT OR REPLACE INTO items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    const arrived = this.db.prepare('UPDATE items SET sent = 1 WHERE grp = ? AND id = ?')
    return this.transaction(() => items.filter((i) => {
      const old = find.get(group, i.id) as { v: number; sig: string } | undefined
      if (sent && old && (old.v > i.v || (old.v === i.v && old.sig >= i.sig))) {
        if (old.sig === i.sig) arrived.run(group, i.id)
        return false
      }
      insert.run(group, i.id, i.kind, i.author, i.target, i.at, i.v, i.sig, Number(sent), this.seal(i.body, `item:${group}:${i.id}`))
      return true
    }))
  }

  async page(group: string, before: number, limit: number) {
    const end = before || Number.MAX_SAFE_INTEGER
    const times = this.rows<{ at: number }>(
      `SELECT at FROM items WHERE grp = ? AND kind = 'msg' AND at < ? ORDER BY at DESC LIMIT ?`, group, end, limit)
    // Messages of the same moment are never split, because the next page starts before the oldest time.
    const from = times.at(-1)?.at ?? end
    const range = `grp = ? AND kind = 'msg' AND at >= ? AND at < ?`
    const messages = this.rows<Row>(`SELECT ${FIELDS} FROM items WHERE ${range} ORDER BY at, id`, group, from, end)
    const reactions = this.rows<Row>(
      `SELECT ${FIELDS} FROM items WHERE grp = ? AND kind = 'react' AND target IN (SELECT id FROM items WHERE ${range}) ORDER BY at, id`,
      group, group, from, end)
    const profiles = this.rows<Row>(`SELECT ${FIELDS} FROM items WHERE grp = ? AND kind = 'profile' ORDER BY at, id`, group)
    const more = this.rows(`SELECT 1 FROM items WHERE grp = ? AND kind = 'msg' AND at < ? LIMIT 1`, group, from).length > 0
    return { items: this.open(group, [...messages, ...reactions, ...profiles]), more }
  }

  async items(group: string, ids: string[]) {
    return this.open(group, this.rows<Row>(
      `SELECT ${FIELDS} FROM items WHERE grp = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY at, id`, group, JSON.stringify(ids)))
  }
  async unsent(group: string) {
    return this.open(group, this.rows<Row>(`SELECT ${FIELDS} FROM items WHERE grp = ? AND sent = 0 ORDER BY at, id`, group))
  }
  async markSent(group: string, ids: string[]) {
    this.run('UPDATE items SET sent = 1 WHERE grp = ? AND id IN (SELECT value FROM json_each(?))', group, JSON.stringify(ids))
  }

  async days(group: string) {
    const days = new Map<number, ReturnType<typeof createHash>>()
    for (const { at, ...i } of this.rows<Pick<GroupItem, 'id' | 'v' | 'sig' | 'at'>>(
      'SELECT id, v, sig, at FROM items WHERE grp = ? AND sent = 1 ORDER BY id', group)) {
      const day = Math.floor(at / DAY_MS)
      if (!days.has(day)) days.set(day, createHash('sha256'))
      days.get(day)!.update(`${i.id} ${i.v} ${i.sig}\n`)
    }
    return [...days].sort(([a], [b]) => a - b).map(([day, hash]): [number, string] => [day, hash.digest('base64url')])
  }
  async index(group: string, day: number) {
    return this.rows<Pick<GroupItem, 'id' | 'v' | 'sig'>>(
      'SELECT id, v, sig FROM items WHERE grp = ? AND sent = 1 AND at >= ? AND at < ? ORDER BY id', group, day * DAY_MS, (day + 1) * DAY_MS
    ).map((i): [string, number, string] => [i.id, i.v, i.sig])
  }

  // ---- files: chunks of 1 MB, each encrypted, at fixed places ----

  private path(group: string, id: string) {
    checkId(group)
    checkId(id)
    return join(this.files, group, id)
  }

  async hasFile(group: string, id: string) {
    return this.rows('SELECT 1 FROM files WHERE grp = ? AND id = ? AND done = 1', group, id).length > 0 && existsSync(this.path(group, id))
  }

  async startFile(group: string, { id, size }: { id: string; size: number }) {
    const path = this.path(group, id)
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_GROUP_FILE_BYTES) throw new Error('bad-size')
    const { limit } = await this.space()
    if (size > limit) throw new Error('no-space')
    await this.makeRoom(limit - size)
    this.run('INSERT OR REPLACE INTO files (grp, id, size, done) VALUES (?, ?, ?, 0)', group, id, size)
    this.writing.set(group + id, { size, chunks: new Set() })
    await mkdir(join(this.files, group), { recursive: true })
    await writeFile(path, '')
  }

  async writeChunk(group: string, id: string, index: number, data: ArrayBuffer) {
    const file = this.writing.get(group + id)
    if (!file) throw new Error('not-started')
    const count = Math.ceil(file.size / CHUNK_BYTES)
    if (!Number.isInteger(index) || index < 0 || index >= count) throw new Error('bad-chunk')
    if (data.byteLength !== Math.min(CHUNK_BYTES, file.size - index * CHUNK_BYTES)) throw new Error('bad-chunk')
    const handle = await open(this.path(group, id), 'r+')
    try {
      await handle.write(this.seal(new Uint8Array(data), `file:${group}:${id}:${index}`), 0, undefined, index * (CHUNK_BYTES + SEAL_BYTES))
    } finally {
      await handle.close()
    }
    file.chunks.add(index)
  }

  async finishFile(group: string, id: string, hash?: string) {
    const file = this.writing.get(group + id)
    if (!file) throw new Error('not-started')
    const sum = createHash('sha256')
    for (let i = 0; i < Math.ceil(file.size / CHUNK_BYTES); i++) {
      const chunk = await this.readChunk(group, id, i)
      if (!chunk) {
        await this.dropFile(group, id)
        throw new Error('incomplete')
      }
      sum.update(new Uint8Array(chunk))
    }
    const found = sum.digest('base64url')
    if (hash !== undefined && hash !== found) {
      await this.dropFile(group, id)
      throw new Error('wrong-content')
    }
    this.writing.delete(group + id)
    this.run('UPDATE files SET done = 1 WHERE grp = ? AND id = ?', group, id)
    return found
  }

  async readChunk(group: string, id: string, index: number) {
    const path = this.path(group, id)
    const [file] = this.rows<{ size: number }>('SELECT size FROM files WHERE grp = ? AND id = ?', group, id)
    const writing = this.writing.get(group + id)
    if (!file || !Number.isInteger(index) || index < 0 || index * CHUNK_BYTES >= file.size || (writing && !writing.chunks.has(index))) return null
    const length = Math.min(CHUNK_BYTES, file.size - index * CHUNK_BYTES) + SEAL_BYTES
    try {
      const handle = await open(path, 'r')
      try {
        const sealed = Buffer.alloc(length)
        await handle.read(sealed, 0, length, index * (CHUNK_BYTES + SEAL_BYTES))
        return new Uint8Array(this.unseal(sealed, `file:${group}:${id}:${index}`)).buffer
      } finally {
        await handle.close()
      }
    } catch {
      // Deleted or damaged by something else. Without the entry it can be loaded again.
      await this.dropFile(group, id)
      return null
    }
  }

  async dropFile(group: string, id: string) {
    const path = this.path(group, id)
    this.writing.delete(group + id)
    this.run('DELETE FROM files WHERE grp = ? AND id = ?', group, id)
    await rm(path, { force: true })
  }

  async space() {
    const [{ used }] = this.rows<{ used: number }>('SELECT COALESCE(SUM(size), 0) AS used FROM files')
    const [limit] = this.rows<{ value: number }>(`SELECT value FROM settings WHERE name = 'space'`)
    return { used, limit: limit?.value ?? DEFAULT_SPACE }
  }
  async setSpace(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('bad-size')
    this.run(`INSERT OR REPLACE INTO settings VALUES ('space', ?)`, limit)
    await this.makeRoom(limit)
  }
  /** Deletes the oldest files until the rest fits. Messages are never deleted. */
  private async makeRoom(target: number) {
    let { used } = await this.space()
    for (const f of this.rows<{ grp: string; id: string; size: number }>('SELECT grp, id, size FROM files WHERE done = 1 ORDER BY n')) {
      if (used <= target) return
      await this.dropFile(f.grp, f.id)
      used -= f.size
    }
  }
}

function checkId(id: unknown) {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('bad-id')
}
