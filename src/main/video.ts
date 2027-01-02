import { app } from 'electron'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'

/** The parts of a child process that are used here. */
export interface Program { stdin: Writable; stdout: Readable; once(event: 'close', then: () => void): unknown }
interface Room { lines: Map<string, (string | null)[]>; screen: string | null }

/** Talks to the program that passes on video in group calls. It runs only while somebody in a call uses video. */
export class VideoHelper {
  private program: Program | null = null
  private rooms = new Map<string, Room>()
  private asked = new Map<number, { ok(sdp: string): void; no(error: Error): void }>()
  private count = 0
  private mbps = 0

  constructor(private start: () => Program, private limited: (e: { room: string; limited: boolean }) => void) {}

  join(room: string, id: string, sdp: string, local: boolean) {
    return new Promise<string>((ok, no) => {
      this.room(room)
      this.run()
      const n = ++this.count
      this.asked.set(n, { ok, no })
      this.say({ n, do: 'join', room, id, sdp, local })
    })
  }
  lines(room: string, id: string, lines: (string | null)[]) {
    this.room(room).lines.set(id, lines)
    this.say({ do: 'lines', room, id, lines })
  }
  screen(room: string, id: string | null) {
    this.room(room).screen = id
    this.say({ do: 'screen', room, id: id ?? '' })
  }
  leave(room: string, id: string) {
    this.rooms.get(room)?.lines.delete(id)
    this.say({ do: 'leave', room, id })
  }
  close(room: string) {
    if (!this.rooms.delete(room)) return
    this.say({ do: 'close', room })
    if (!this.rooms.size) this.stop()
  }
  limit(mbps: number) {
    this.mbps = mbps
    this.say({ do: 'limit', mbps })
  }
  /** The program ends by itself when its input closes. */
  stop() {
    const { program } = this
    this.ended()
    program?.stdin.end()
  }

  private room(name: string) {
    let room = this.rooms.get(name)
    if (!room) this.rooms.set(name, (room = { lines: new Map(), screen: null }))
    return room
  }
  private say(order: object) { this.program?.stdin.write(JSON.stringify(order) + '\n') }

  private run() {
    if (this.program) return
    const program = (this.program = this.start())
    program.once('close', () => { if (this.program === program) this.ended() })
    // Writing to a program that just ended is an error, and `close` follows.
    program.stdin.on('error', () => {})
    let rest = ''
    program.stdout.setEncoding('utf8').on('data', (text: string) => {
      const lines = (rest + text).split('\n')
      rest = lines.pop()!
      for (const line of lines) this.hear(JSON.parse(line))
    })
    this.say({ do: 'limit', mbps: this.mbps })
    for (const [room, { lines, screen }] of this.rooms) {
      for (const [id, whose] of lines) this.say({ do: 'lines', room, id, lines: whose })
      if (screen) this.say({ do: 'screen', room, id: screen })
    }
  }
  private hear({ n, sdp, error, room, limited }: { n?: number; sdp?: string; error?: string; room?: string; limited?: boolean }) {
    if (room !== undefined && limited !== undefined) return this.limited({ room, limited })
    const asked = this.asked.get(n!)
    this.asked.delete(n!)
    if (sdp) asked?.ok(sdp)
    else asked?.no(new Error(error ?? 'video-failed'))
  }
  private ended() {
    this.program = null
    for (const { no } of this.asked.values()) no(new Error('video-stopped'))
    this.asked.clear()
  }
}

/** The program lies beside the app in an installed Tincan, and in the project folder otherwise. */
export function startVideoProgram(): Program {
  const os = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'
  const folder = app.isPackaged ? join(process.resourcesPath, 'helper') : join(__dirname, `../../helper/bin/${os}-${process.arch}`)
  const child = spawn(join(folder, `tincan-video${os === 'win' ? '.exe' : ''}`), { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  // `close` follows, which fails what was asked.
  child.on('error', (error) => console.warn('video helper', error))
  return child
}
