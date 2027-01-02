import type { VoiceLink, VoiceRtc } from '../src/renderer/src/lib/group/call'
import { LINES } from '../src/renderer/src/lib/group/call-messages'

/** A track that knows where its sound comes from: a microphone, or what the other side sends on a line. */
export interface FakeTrack { from(): string | null }
export const asTrack = (t: FakeTrack) => t as unknown as MediaStreamTrack
export const source = (t: MediaStreamTrack | null) => (t as unknown as FakeTrack | null)?.from() ?? null

class End implements VoiceLink {
  other?: End
  open = true
  sent: (MediaStreamTrack | null)[] = Array(LINES).fill(null)
  incoming: MediaStreamTrack[]
  private gone = () => {}
  constructor(private ends: Set<End>, lines: number) {
    ends.add(this)
    this.incoming = Array.from({ length: lines }, (_, n) => asTrack({ from: () => (this.open && this.other?.open ? source(this.other.sent[n]) : null) }))
  }
  send(line: number, track: MediaStreamTrack | null) { this.sent[line] = track }
  lost(then: () => void) { this.gone = then }
  close() {
    if (!this.open) return
    this.open = false
    this.ends.delete(this)
    setTimeout(() => this.other?.fail(), 2)
  }
  fail() {
    if (!this.open) return
    this.open = false
    this.ends.delete(this)
    this.gone()
  }
}

const offers = new Map<string, { guest: End; online(): boolean }>()
let ids = 0

/** One PC's voice connections, in memory. */
export class FakeVoice implements VoiceRtc {
  private ends = new Set<End>()
  constructor(private online: () => boolean) {}
  get open() { return this.ends.size }

  /** Every voice connection of this PC breaks. Both sides notice. */
  cut() { for (const end of [...this.ends]) { end.fail(); end.other?.fail() } }

  async offer(mine: MediaStreamTrack | null) {
    const guest = new End(this.ends, LINES), sdp = `offer ${++ids}`
    guest.sent[0] = mine
    offers.set(sdp, { guest, online: this.online })
    return {
      sdp, cancel: () => guest.close(),
      accept: async (): Promise<VoiceLink> => {
        await new Promise((r) => setTimeout(r, 2))
        if (!guest.open || !this.online()) throw new Error('not connected')
        return guest
      }
    }
  }
  async answer(offer: string) {
    const { guest } = offers.get(offer)!
    const link = new End(this.ends, 1)
    link.other = guest
    guest.other = link
    return { sdp: `answer to ${offer}`, link }
  }
}
