import {
  AUTO_PICTURE_BYTES, MAX_GROUP_FILE_BYTES, type GroupFile, type GroupItem, type GroupStorage
} from '../../../../../shared/group'
import { CHUNK_BYTES } from '../../../../../shared/protocol'
import { randomId } from '../crypto'
import { fileType, isPicture } from '../files'
import type { FileMessage } from './link'
import type { FileHooks, GroupNode } from './node'

/** `remote`: can be asked for. `away`: nobody who is connected has it. `failed`: no space, or the content was wrong. */
export interface FileProgress { state: 'here' | 'remote' | 'loading' | 'away' | 'failed'; done: number }
type Message = Pick<GroupItem, 'id' | 'author'>

interface Job {
  item: Message
  file: GroupFile
  state: FileProgress['state']
  done: number
  /** Chunks that are still to be asked for. Null until there is a place to write them. */
  todo: number[] | null
  left: number
  /** PCs that said they do not have it. */
  lacking: Set<string>
  pausedUntil: number
  waiters: { ok(): void; no(e: Error): void }[]
}
interface Request { job: Job; index: number; from: string; data: Uint8Array<ArrayBuffer>; got: number; heard: number }

const PIECE_BYTES = 64 * 1024
/** Number of the request and place in the chunk, before each piece. */
const HEADER_BYTES = 8
const PER_FILE = 4
const LARGE_FILES = 2
const MAX_SERVED = 32

/**
 * Moves files between the PCs of a group. Whoever wants a file asks for its chunks: guests ask the host, the host
 * asks the author first and then the others. The host loads every new file, everyone loads pictures.
 */
export class GroupFiles implements FileHooks {
  private jobs = new Map<string, Job>()
  private requests = new Map<number, Request>()
  private served = new Map<string, number>()
  /** Files that a stored message has, by message. */
  private known = new Map<string, GroupFile | null>()
  private count = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private pause: number
  private silence: number

  constructor(
    private node: GroupNode, private store: GroupStorage, private group: string,
    private changed: (id: string, progress: FileProgress) => void, times: { pause?: number; silence?: number } = {}
  ) {
    this.pause = times.pause ?? 1000
    this.silence = times.silence ?? 30_000
    node.files = this
  }

  // ---- what the app calls ----

  /** Copies a file into the store. The result goes into the message. */
  async add(file: File, progress: (done: number) => void): Promise<GroupFile> {
    if (file.size > MAX_GROUP_FILE_BYTES) throw new Error('too-big')
    const id = randomId()
    await this.store.startFile(this.group, { id, size: file.size })
    try {
      for (let i = 0; i * CHUNK_BYTES < file.size; i++) {
        await this.store.writeChunk(this.group, id, i, await file.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES).arrayBuffer())
        progress(Math.min(file.size, (i + 1) * CHUNK_BYTES))
      }
      return { id, name: file.name, type: fileType(file), size: file.size, hash: await this.store.finishFile(this.group, id) }
    } catch (error) {
      await this.store.dropFile(this.group, id)
      throw error
    }
  }

  /** For every message with a file that is shown. `fresh`: it just arrived, so the host should have the file too. */
  async seen(item: Message, file: GroupFile, fresh: boolean) {
    const old = this.jobs.get(file.id)
    if (old && old.state !== 'here') return
    if (await this.store.hasFile(this.group, file.id)) return this.report(file.id, 'here', file.size)
    const job = this.job(item, file)
    if (job.state === 'loading') return
    let wanted = isPicture(file) && file.size <= AUTO_PICTURE_BYTES
    if (!wanted && this.node.state.phase === 'hosting') {
      const { used, limit } = await this.store.space()
      // Older files are loaded again only when nothing has to make room for them.
      wanted = fresh || used + file.size <= limit
    }
    if (wanted) this.start(job)
    else this.show(job, this.node.links.size ? 'remote' : 'away')
  }

  /** Resolves when the file is here. Fails with `away` when nobody who is connected has it. It goes on by itself when they are back. */
  async load(item: Message, file: GroupFile) {
    if (await this.store.hasFile(this.group, file.id)) return this.report(file.id, 'here', file.size)
    const job = this.job(item, file)
    return new Promise<void>((ok, no) => {
      job.waiters.push({ ok, no })
      this.start(job)
    })
  }

  async *read(file: GroupFile) {
    if (!(await this.store.hasFile(this.group, file.id))) throw new Error('not-here')
    for (let i = 0; i * CHUNK_BYTES < file.size; i++) {
      const chunk = await this.store.readChunk(this.group, file.id, i)
      if (!chunk) throw new Error('not-here')
      yield chunk
    }
  }
  async open(file: GroupFile) {
    const parts: ArrayBuffer[] = []
    for await (const chunk of this.read(file)) parts.push(chunk)
    return new Blob(parts, { type: isPicture(file) ? file.type : 'application/octet-stream' })
  }

  replaced(old: GroupItem, now: GroupItem) {
    this.known.delete(now.id)
    const file = groupFile(old)
    if (file && groupFile(now)?.id !== file.id) this.drop(file.id).catch(() => {})
  }
  private async drop(id: string) {
    // Another message may have the same file, and its author did not delete it.
    for (let before = 0, more = true; more;) {
      const page = await this.store.page(this.group, before, 1000)
      const messages = page.items.filter((i) => i.kind === 'msg')
      if (messages.some((i) => groupFile(i)?.id === id)) return
      more = page.more
      before = Math.min(...messages.map((i) => i.at))
    }
    for (const [n, r] of this.requests) if (r.job.file.id === id) this.requests.delete(n)
    const job = this.jobs.get(id)
    if (job) this.show(job, 'failed')
    await this.store.dropFile(this.group, id)
  }

  close() {
    clearTimeout(this.timer)
    this.jobs.clear()
    this.requests.clear()
  }

  // ---- loading ----

  private job(item: Message, file: GroupFile) {
    let job = this.jobs.get(file.id)
    if (!job) {
      job = { item, file, state: 'remote', done: 0, todo: null, left: 0, lacking: new Set(), pausedUntil: 0, waiters: [] }
      this.jobs.set(file.id, job)
    }
    return job
  }

  private report(id: string, state: FileProgress['state'], done: number) { this.changed(id, { state, done }) }
  private show(job: Job, state: FileProgress['state']) {
    job.state = state
    this.report(job.file.id, state, job.done)
    if (state !== 'here' && state !== 'away' && state !== 'failed') return
    for (const w of job.waiters.splice(0)) if (state === 'here') w.ok(); else w.no(new Error(state))
    if (state !== 'away') this.jobs.delete(job.file.id)
  }

  private start(job: Job) {
    if (job.state === 'loading') return
    job.lacking.clear()
    job.pausedUntil = 0
    this.show(job, 'loading')
    if (job.todo) return this.next()
    const { id, size } = job.file
    this.store.startFile(this.group, { id, size }).then(() => {
      job.todo = Array.from({ length: Math.ceil(size / CHUNK_BYTES) }, (_, i) => i)
      job.left = job.todo.length
      if (job.left) this.next()
      else void this.finish(job)
    }, () => this.show(job, 'failed'))
  }

  private source(job: Job) {
    const ids = [...this.node.links.keys()].filter((id) => !job.lacking.has(id))
    return ids.find((id) => id === job.item.author) ?? ids[0]
  }

  /** Asks for as many chunks as may be on their way. Pictures do not wait for large files. */
  private next() {
    clearTimeout(this.timer)
    const now = Date.now()
    for (const r of [...this.requests.values()]) {
      if (now - r.heard < this.silence) continue
      r.job.lacking.add(r.from)
      this.giveBack(r)
    }
    let large = 0
    for (const job of [...this.jobs.values()]) {
      if (job.state !== 'loading' || !job.todo) continue
      const small = isPicture(job.file) && job.file.size <= AUTO_PICTURE_BYTES
      if (!small && ++large > LARGE_FILES) continue
      const from = this.source(job)
      const active = [...this.requests.values()].filter((r) => r.job === job).length
      if (!from) {
        if (!active) this.show(job, 'away')
        continue
      }
      if (job.pausedUntil > now) continue
      for (let n = active; n < PER_FILE && job.todo.length; n++) this.ask(job, job.todo.shift()!, from)
    }
    if ([...this.jobs.values()].some((j) => j.state === 'loading')) this.timer = setTimeout(() => this.next(), this.pause)
  }

  private ask(job: Job, index: number, from: string) {
    const n = (this.count = (this.count + 1) % 0xffffffff)
    const size = Math.min(CHUNK_BYTES, job.file.size - index * CHUNK_BYTES)
    this.requests.set(n, { job, index, from, data: new Uint8Array(size), got: 0, heard: Date.now() })
    this.node.links.get(from)?.send({ t: 'chunk-get', n, item: job.item.id, file: job.file.id, i: index }).catch(() => {})
  }
  private giveBack(request: Request) {
    for (const [n, r] of this.requests) if (r === request) this.requests.delete(n)
    request.job.todo!.push(request.index)
    request.job.todo!.sort((a, b) => a - b)
  }

  private async finish(job: Job) {
    try {
      await this.store.finishFile(this.group, job.file.id, job.file.hash)
      job.done = job.file.size
      this.show(job, 'here')
    } catch {
      job.done = 0
      this.show(job, 'failed')
    }
    this.next()
  }

  piece(from: string, piece: ArrayBuffer) {
    if (piece.byteLength <= HEADER_BYTES) return
    const view = new DataView(piece)
    const n = view.getUint32(0), request = this.requests.get(n)
    const data = new Uint8Array(piece, HEADER_BYTES)
    if (!request || request.from !== from || view.getUint32(4) !== request.got || request.got + data.length > request.data.length) return
    const { job } = request
    request.data.set(data, request.got)
    request.got += data.length
    // The others wait in the same row, so they are not silent.
    for (const r of this.requests.values()) if (r.from === from) r.heard = Date.now()
    if (request.got < request.data.length) return
    this.requests.delete(n)
    this.store.writeChunk(this.group, job.file.id, request.index, request.data.buffer).then(() => {
      if (job.state !== 'loading' && job.state !== 'away') return
      job.done += request.data.length
      if (--job.left === 0) return this.finish(job)
      this.report(job.file.id, job.state, job.done)
    }, () => this.show(job, 'failed'))
    this.next()
  }

  // ---- giving ----

  message(from: string, m: FileMessage) {
    if (m.t === 'chunk-get') return void this.serve(from, m).catch(() => {})
    const request = this.requests.get(m.n)
    if (!request || request.from !== from) return
    const { job } = request
    this.giveBack(request)
    if (m.wait) job.pausedUntil = Date.now() + this.pause
    else job.lacking.add(from)
    this.next()
  }

  private async fileOf(item: string) {
    if (!this.known.has(item)) {
      const [message] = await this.store.items(this.group, [item])
      if (!message) return null
      this.known.set(item, groupFile(message))
    }
    return this.known.get(item)!
  }

  private async serve(from: string, { n, item, file: id, i }: Extract<FileMessage, { t: 'chunk-get' }>) {
    if (!Number.isInteger(n) || typeof item !== 'string' || typeof id !== 'string') return
    const answer = (wait: boolean) => this.node.links.get(from)?.send({ t: 'chunk-none', n, wait })
    const file = await this.fileOf(item)
    if (file?.id !== id) return answer(false)
    const active = this.served.get(from) ?? 0
    if (active >= MAX_SERVED) return answer(true)
    this.served.set(from, active + 1)
    try {
      const chunk = await this.store.readChunk(this.group, id, i)
      if (!chunk) return await answer(await this.fetchFor(from, item, file))
      for (let at = 0; at < chunk.byteLength; at += PIECE_BYTES) {
        const data = new Uint8Array(chunk, at, Math.min(PIECE_BYTES, chunk.byteLength - at))
        const piece = new Uint8Array(HEADER_BYTES + data.length)
        const view = new DataView(piece.buffer)
        view.setUint32(0, n)
        view.setUint32(4, at)
        piece.set(data, HEADER_BYTES)
        await this.node.links.get(from)?.sendPiece(piece.buffer)
      }
    } finally {
      this.served.set(from, this.served.get(from)! - 1)
    }
  }

  /** The host gets a file that a guest wants. Returns whether it is worth waiting for. */
  private async fetchFor(from: string, item: string, file: GroupFile) {
    if (this.node.state.phase !== 'hosting') return false
    const [message] = await this.store.items(this.group, [item])
    const job = this.job(message, file)
    // The guest who asks does not have it.
    if (job.state === 'remote') {
      this.start(job)
      job.lacking.add(from)
    }
    return job.state === 'loading'
  }

  /** Someone connected or left. */
  links() {
    const { links } = this.node
    for (const r of [...this.requests.values()]) if (!links.has(r.from)) this.giveBack(r)
    for (const job of [...this.jobs.values()]) {
      for (const id of job.lacking) if (!links.has(id)) job.lacking.delete(id)
      if (job.state === 'away' && links.size) {
        if (job.todo) this.start(job)
        else this.show(job, 'remote')
      } else if (job.state === 'remote' && !links.size) this.show(job, 'away')
    }
    this.next()
  }
}

/** The file of a message, when it has the right form. */
export function groupFile(item: Pick<GroupItem, 'kind' | 'body'>): GroupFile | null {
  if (item.kind !== 'msg') return null
  try {
    const f = JSON.parse(item.body).file as GroupFile | undefined
    if (!f || !/^[A-Za-z0-9_-]{22}$/.test(f.id) || typeof f.name !== 'string' || typeof f.type !== 'string' || typeof f.hash !== 'string') return null
    if (!Number.isSafeInteger(f.size) || f.size < 0 || f.size > MAX_GROUP_FILE_BYTES) return null
    return { id: f.id, name: f.name.slice(0, 255), type: f.type, size: f.size, hash: f.hash }
  } catch {
    return null
  }
}
