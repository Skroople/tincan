import type { GroupItem, Roster } from '../../../../../shared/group'

export type LinkMessage =
  | { t: 'roster'; roster: Roster }
  /** From the host: who is connected, and the time. */
  | { t: 'online'; ids: string[]; now: number }
  | { t: 'days'; days: [day: number, hash: string][] }
  /** Every item of one day, in parts. `more` announces another part. */
  | { t: 'index'; day: number; ids: [id: string, v: number, sig: string][]; more: boolean }
  | { t: 'items'; items: GroupItem[] }
  | { t: 'have'; ids: [id: string, sig: string][] }
  | FileMessage
export type FileMessage =
  /** `item` is the message that has the file, which shows that it was meant for the group. */
  | { t: 'chunk-get'; n: number; item: string; file: string; i: number }
  /** `wait`: this PC is still loading it. Otherwise it does not have the file. */
  | { t: 'chunk-none'; n: number; wait: boolean }

/** A direct connection between two PCs of a group. Messages arrive complete and in order. */
export interface Link {
  /** Resolves when it was handed over, so that large amounts can be sent piece by piece. */
  send(message: LinkMessage): Promise<void>
  sendPiece(piece: ArrayBuffer): Promise<void>
  on(events: { message(m: unknown): void; piece(p: ArrayBuffer): void; closed(): void }): void
  /** What was sent before still arrives. */
  close(): void
}
/** Makes links. The texts go through the handshake to the other side. */
export interface Rtc {
  offer(): Promise<{ sdp: string; accept(answer: string): Promise<Link>; cancel(): void }>
  answer(offer: string): Promise<{ sdp: string; link: Promise<Link> }>
}
/** The most one message may take, in bytes. */
export const MAX_MESSAGE_BYTES = 256 * 1024
