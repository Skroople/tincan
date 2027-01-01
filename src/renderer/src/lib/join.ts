import type { Account } from '../../../../shared/app'
import type { Item, MemberId } from '../../../../shared/protocol'
import type { Invite } from './crypto'
import { deriveKeys, newInvite, randomId, serverAddress } from './crypto'
import { openItems } from './chat'

export type JoinResult =
  | { ok: true; account: Account }
  | { ok: false; error: string }
  /** Both places are taken. Someone who reinstalled picks who they are. */
  | { ok: false; full: { id: MemberId; name: string }[] }

const UNREACHABLE = 'The server did not answer. Check the address and your internet connection.'

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', body: JSON.stringify(body), headers, signal: AbortSignal.timeout(10_000) }).catch(() => null)

export async function createConversation(address: string, setupKey: string): Promise<{ invite: Invite } | { error: string }> {
  const server = serverAddress(address)
  if (!server) return { error: 'That is not a server address. It looks like tincan.yourname.workers.dev.' }
  const invite = newInvite(server)
  const { roomToken } = await deriveKeys(invite.secret)
  const response = await post(`${server}/c/${invite.conversation}`, { roomToken }, { 'X-Setup-Key': setupKey.trim() })
  if (!response) return { error: UNREACHABLE }
  if (response.status === 403) return { error: 'The server did not accept that setup key.' }
  return response.ok ? { invite } : { error: 'There is no Tincan server at that address.' }
}

export async function joinConversation(invite: Invite, replace?: MemberId): Promise<JoinResult> {
  const { roomToken, contentKey } = await deriveKeys(invite.secret)
  const memberToken = randomId(32)
  const response = await post(`${invite.server}/c/${invite.conversation}/join`, { roomToken, memberToken, replace })
  if (!response) return { ok: false, error: UNREACHABLE }
  if (response.ok) {
    const { you: me } = (await response.json()) as { you: MemberId }
    return { ok: true, account: { ...invite, memberToken, me } }
  }
  if (response.status === 409) {
    const { profiles } = (await response.json()) as { profiles: Item[] }
    const names = new Map((await openItems(contentKey, profiles)).map((p) => [p.item.author, (p.value as { name: string } | null)?.name]))
    return { ok: false, full: (['a', 'b'] as const).map((id) => ({ id, name: names.get(id) ?? (id === 'a' ? 'First person' : 'Second person') })) }
  }
  return { ok: false, error: 'This invite code does not open a conversation on its server.' }
}
