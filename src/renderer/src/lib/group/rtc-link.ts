import { LOST_MS, dropConnection, newConnection } from './link'

/** A connection with only sound or pictures, as the voices and the video of a group call use it. */
export class RtcLink {
  readonly pc = newConnection()
  protected over = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private gone = () => {}
  private settle!: { ok(): void; no(error: Error): void }
  readonly connected = new Promise<void>((ok, no) => { this.settle = { ok, no } })

  constructor() {
    this.connected.catch(() => {})
    this.pc.onconnectionstatechange = () => {
      const { connectionState } = this.pc
      if (connectionState === 'failed' || connectionState === 'closed') this.fail()
      if (connectionState === 'disconnected') this.wait(LOST_MS)
      if (connectionState === 'connected') { clearTimeout(this.timer); this.settle.ok() }
    }
  }
  wait(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.fail(), ms)
  }
  lost(then: () => void) { this.gone = then }
  private fail() {
    if (this.over) return
    this.close()
    this.gone()
  }
  close() {
    this.over = true
    clearTimeout(this.timer)
    this.settle.no(new Error('no-connection'))
    dropConnection(this.pc)
  }
}
