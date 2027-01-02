import type { MessageBody } from './chat'

/** For comparing: without capitals, accents or the difference between the dotted and the dotless i. */
const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i')

/** Whether every word of the search occurs in the message or its file's name. */
export function matches(message: Pick<MessageBody, 'text' | 'file'>, query: string) {
  const words = plain(query).split(/\s+/).filter(Boolean)
  const text = plain(`${message.text} ${message.file?.name ?? ''}`)
  return words.length > 0 && words.every((w) => text.includes(w))
}

/** Splits a text at each `@Name`. Only whole names count, so `@Anna` does not name Ann. */
export function nameParts(text: string, names: string[]): { text: string; name?: string }[] {
  const known = names.filter(Boolean).sort((a, b) => b.length - a.length)
  if (!known.length || !text.includes('@')) return [{ text }]
  const any = known.map((n) => n.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('|')
  return text.split(new RegExp(`(?<![\\p{L}\\p{N}])(@(?:${any}))(?![\\p{L}\\p{N}])`, 'iu')).map((part, i) =>
    i % 2 ? { text: part, name: known.find((n) => n.toLowerCase() === part.slice(1).toLowerCase()) ?? part.slice(1) } : { text: part })
    .filter((part) => part.text)
}

/** The names to offer while `@...` is being typed in front of the caret, and where it starts. */
export function suggestions(text: string, caret: number, names: string[]) {
  const before = text.slice(0, caret), at = before.lastIndexOf('@')
  if (at < 0 || /[\p{L}\p{N}]$/u.test(before.slice(0, at))) return null
  const start = plain(before.slice(at + 1))
  const fitting = names.filter((n) => plain(n).startsWith(start))
  return fitting.length ? { at, names: fitting } : null
}

const TELL_MS = 3000
const SHOW_MS = 6000

/** Who is writing right now. Never stored. */
export class Typing {
  private told = 0
  private seen = new Map<string, ReturnType<typeof setTimeout>>()
  constructor(private send: () => void, private changed: (ids: string[]) => void) {}

  /** This person pressed a key. */
  wrote() {
    if (Date.now() - this.told < TELL_MS) return
    this.told = Date.now()
    this.send()
  }
  /** This person's message is out. */
  sent() { this.told = 0 }

  sees(id: string) {
    const known = this.seen.has(id)
    clearTimeout(this.seen.get(id))
    this.seen.set(id, setTimeout(() => this.stopped(id), SHOW_MS))
    if (!known) this.changed([...this.seen.keys()])
  }
  stopped(id: string) {
    if (!this.seen.has(id)) return
    clearTimeout(this.seen.get(id))
    this.seen.delete(id)
    this.changed([...this.seen.keys()])
  }
  close() {
    for (const timer of this.seen.values()) clearTimeout(timer)
    this.seen.clear()
  }
}
