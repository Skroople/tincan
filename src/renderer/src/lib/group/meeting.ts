import { MEETING_CLOSED, MEETING_PING_MS, type FromMeeting, type GroupCode, type ToMeeting } from '../../../../../shared/group'

export interface MeetingEvents {
  /** Connected. `clock` is how far the server's clock is ahead of this PC's, in ms. */
  open(hosts: number[], clock: number): void
  hosts(ids: number[]): void
  message(from: number, body: string): void
  /** It tries again by itself. `off`: the server's owner switched groups off. */
  closed(why: 'lost' | 'off'): void
}
export interface MeetingPoint { send(to: number, body: string): void; close(): void }
export type OpenMeeting = (code: GroupCode, as: 'host' | 'guest', events: MeetingEvents) => MeetingPoint

const RETRY_MS = [500, 1000, 2000, 5000, 10_000]
const PONG_MS = 10_000
/** After being refused: too many connections, or groups are off. */
const BUSY_MS = 60_000
const OFF_MS = 600_000

/** Keeps a connection to the place where the PCs of a group find each other. */
export const openMeeting: OpenMeeting = (code, as, events) => {
  const address = `${code.server.replace(/^http/, 'ws')}/g/${code.group}/ws?as=${as}`
  let ws: WebSocket | null = null
  let attempts = 0
  let ended = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let ping: ReturnType<typeof setTimeout> | undefined

  function connect() {
    clearTimeout(retry)
    const mine = (ws = new WebSocket(address))
    mine.onmessage = (e) => {
      if (mine !== ws) return
      if (e.data === 'pong') return pingLater()
      const m: FromMeeting = JSON.parse(e.data)
      if (m.t === 'you') {
        attempts = 0
        pingLater()
        events.open(m.hosts, m.now - Date.now())
      } else if (m.t === 'hosts') events.hosts(m.hosts)
      else if (m.t === 'from') events.message(m.from, m.body)
    }
    mine.onclose = (e) => { if (mine === ws) dropped(e.code) }
  }
  function pingLater() {
    clearTimeout(ping)
    ping = setTimeout(() => {
      ws?.send('ping')
      ping = setTimeout(() => dropped(0), PONG_MS)
    }, MEETING_PING_MS)
  }
  function dropped(closeCode: number) {
    const old = ws
    ws = null
    old?.close()
    clearTimeout(ping)
    if (ended) return
    const off = closeCode === MEETING_CLOSED.off
    const refused = closeCode === MEETING_CLOSED.busy || closeCode === MEETING_CLOSED.full
    retry = setTimeout(connect, off ? OFF_MS : refused ? BUSY_MS : RETRY_MS[Math.min(attempts++, RETRY_MS.length - 1)])
    events.closed(off ? 'off' : 'lost')
  }

  const stopWatching = onWake(() => {
    attempts = 0
    dropped(0)
    if (!ended) connect()
  })
  connect()
  return {
    send(to, body) {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'to', to, body } satisfies ToMeeting))
    },
    close() {
      ended = true
      stopWatching()
      clearTimeout(retry)
      dropped(0)
    }
  }
}

const TICK_MS = 5000
const ASLEEP_MS = 20_000

/** Calls `run` when the computer was asleep. Its connections look open then, but nobody is there any more. */
export function onWake(run: () => void) {
  let last = Date.now()
  const timer = setInterval(() => {
    const slept = Date.now() - last > ASLEEP_MS
    last = Date.now()
    if (slept) run()
  }, TICK_MS)
  return () => clearInterval(timer)
}
