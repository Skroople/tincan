import type { ScreenChoice } from '../../../../../shared/app'

/** What this PC puts on its video connection. `cameraLarge`: also in the large size. */
export interface Sending { camera: MediaStream | null; cameraLarge: boolean; screen: MediaStream | null; choice: ScreenChoice }
export interface Received { width: number; height: number; fps: number }
/** One person's connection to the program that passes video on. The streams stay, and the host decides whose picture is on them. */
export interface VideoLink {
  cameras: MediaStream[]
  /** With its sound. */
  screen: MediaStream
  send(what: Sending): void
  /** What arrives of the shared screen right now. */
  measure(): Promise<Received>
  lost(then: () => void): void
  close(): void
}
export interface VideoRtc {
  offer(): Promise<{ sdp: string; accept(answer: string): Promise<VideoLink>; cancel(): void }>
}
export type VideoStatus = 'ready' | 'connecting' | 'on' | 'failed'

const ANSWER_MS = 10_000
const RETRY_MS = 1000
const TRIES = 3

/** Waits for the host's answer to the latest offer. */
export class Answer {
  private open: { n: number; done(sdp: string): void; fail(): void } | null = null
  wait(n: number, send: () => Promise<void> | undefined) {
    this.stop()
    return new Promise<string>((done, fail) => {
      const late = setTimeout(() => fail(new Error('no answer')), ANSWER_MS)
      const stop = (then: () => void) => { clearTimeout(late); this.open = null; then() }
      this.open = { n, done: (sdp) => stop(() => done(sdp)), fail: () => stop(() => fail(new Error('stopped'))) }
      send()?.catch(fail)
    })
  }
  /** Null when the host refuses. */
  got(n: number, sdp: string | null) {
    if (this.open?.n !== n) return
    if (sdp === null) this.open.fail()
    else this.open.done(sdp)
  }
  stop() { this.open?.fail() }
}

/** Keeps this PC's video connection while the call wants one. */
export class CallVideo {
  status: VideoStatus = 'ready'
  link: VideoLink | null = null
  private turn = 0
  private failures = 0
  private retry: ReturnType<typeof setTimeout> | undefined
  private sent: Sending | null = null

  /** `ask` brings an offer to the host and returns the answer. */
  constructor(private rtc: VideoRtc, private ask: (n: number, sdp: string) => Promise<string>, private changed: () => void, private retryMs = RETRY_MS) {}

  open() { if (this.status === 'ready') void this.connect() }
  /** There is a new reason to try. */
  again() {
    this.failures = 0
    if (this.status === 'failed') this.status = 'ready'
  }
  send(what: Sending) {
    const { link, sent } = this
    if (!link || (sent && (Object.keys(what) as (keyof Sending)[]).every((k) => what[k] === sent[k]))) return
    this.sent = what
    link.send(what)
  }
  close() {
    this.turn++
    clearTimeout(this.retry)
    this.link?.close()
    this.link = null
    this.status = 'ready'
    this.failures = 0
  }

  private async connect() {
    const turn = ++this.turn
    let offer: Awaited<ReturnType<VideoRtc['offer']>> | undefined
    this.status = 'connecting'
    try {
      offer = await this.rtc.offer()
      if (turn !== this.turn) return offer.cancel()
      const link = await offer.accept(await this.ask(turn, offer.sdp))
      if (turn !== this.turn) return link.close()
      this.link = link
      this.sent = null
      this.failures = 0
      this.status = 'on'
      link.lost(() => {
        if (this.link !== link) return
        this.link = null
        this.status = 'ready'
        this.changed()
      })
      this.changed()
    } catch (error) {
      offer?.cancel()
      if (turn !== this.turn) return
      console.warn('group video', error)
      if (++this.failures < TRIES) this.retry = setTimeout(() => void this.connect(), this.retryMs)
      else {
        this.status = 'failed'
        this.changed()
      }
    }
  }
}
