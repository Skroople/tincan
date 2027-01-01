import { expect, test } from 'vitest'
import type { GroupCode, Roster } from '../shared/group'
import { randomId } from '../src/renderer/src/lib/crypto'
import { answerGuest, knock, type Context, type Gate, type Known, type Refusal } from '../src/renderer/src/lib/group/handshake'
import { newMember, signRoster } from '../src/renderer/src/lib/group/identity'

const [ada, can, eve] = await Promise.all([newMember(), newMember(), newMember()])
const code: GroupCode = { group: randomId(), creator: ada.me, secret: randomId(), server: 'https://meet.example.com' }
const roster = (members: string[], over: Partial<Roster> = {}) =>
  signRoster(ada.key, { group: code.group, v: 1, name: 'Secret friends', creator: ada.me, members, removed: [], ...over })
const both = await roster([ada.me, can.me])
const as = (who: typeof ada, r: Roster | null, c = code): Context => ({ code: c, me: who.me, key: who.key, roster: r })
const isKnown = (h: Known | Refusal): h is Known => 'offer' in h

/** Carries the messages like the meeting point does, and keeps what it could read. */
function meet(guest: Context, host: Context, gate: Partial<Gate> = {}, change: (body: string, n: number) => string | string[] = (b) => b) {
  const seen: string[] = []
  const calls: { id: string; invited: boolean; roster: Roster | null }[] = []
  const carry = (to: () => { receive(body: string): void }) => (body: string) => {
    seen.push(body)
    for (const b of [change(body, seen.length)].flat()) queueMicrotask(() => to().receive(b))
  }
  const h = answerGuest(() => host, carry(() => g), {
    admit: async (id, invited, r) => { calls.push({ id, invited, roster: r }); return null }, answer: async (_id, sdp) => `answer to ${sdp}`, ...gate
  })
  const g: ReturnType<typeof knock> = knock(guest, carry(() => h), 300)
  return { seen, calls, host: g.host }
}

test('a member and a host recognise each other, and the connection data arrives', async () => {
  const m = meet(as(can, both), as(ada, both))
  const host = await m.host
  if (!isKnown(host)) throw new Error(host.why)
  expect(host.id).toBe(ada.me)
  expect(await host.offer('offer 1.2.3.4')).toEqual({ sdp: 'answer to offer 1.2.3.4' })
  expect(m.calls).toEqual([{ id: can.me, invited: false, roster: null }])
})

test('the meeting point reads no id, name or address, also not by knocking itself', async () => {
  const m = meet(as(can, both), as(ada, both))
  const host = await m.host
  if (isKnown(host)) await host.offer('offer 1.2.3.4')
  expect(m.seen).toHaveLength(4)
  const text = m.seen.join('\n') + m.seen.map((b) => Object.values(JSON.parse(b)).map((v) => Buffer.from(String(v), 'base64url').toString('latin1')).join('')).join('\n')
  for (const secret of [ada.me, can.me, 'Secret friends', '1.2.3.4', code.secret, code.group]) expect(text).not.toContain(secret)
  // The server knows the group's address, but not who created it.
  await expect(meet(as(eve, null, { ...code, creator: eve.me }), as(ada, both)).host).rejects.toThrow()
})

test('a newcomer with the code is invited, with a wrong secret is not', async () => {
  for (const [secret, invited] of [[code.secret, true], [randomId(), false]] as const) {
    const m = meet(as(eve, null, { ...code, secret }), as(ada, both))
    const host = await m.host
    if (!isKnown(host)) throw new Error(host.why)
    await host.offer('x')
    expect(m.calls).toEqual([{ id: eve.me, invited, roster: null }])
  }
})

test('a newcomer accepts only the creator as host', async () => {
  expect(await meet(as(eve, null), as(can, both)).host).toMatchObject({ why: 'not-creator' })
})

test('whoever has the older member list learns the newer one', async () => {
  const withEve = await roster([ada.me, can.me, eve.me], { v: 2 })
  // Can was away when Eve was added, and Eve hosts now.
  const host = await meet(as(can, both), as(eve, withEve)).host
  expect(host).toMatchObject({ id: eve.me, roster: withEve })
  // The other way round: the host was away.
  const m = meet(as(eve, withEve), as(can, both))
  const old = await m.host
  if (!isKnown(old)) throw new Error(old.why)
  await old.offer('x')
  expect(m.calls[0].roster).toEqual(withEve)
})

test('a removed member gets the signed list that says so', async () => {
  const without = await roster([ada.me], { v: 2, removed: [can.me] })
  const m = meet(as(can, both), as(ada, without))
  expect(await m.host).toEqual({ why: 'removed', roster: without })
  expect(m.seen).toHaveLength(2)
})

test('the guest says nothing about itself to a host it cannot trust', async () => {
  const m = meet(as(can, both), as(eve, both))
  await expect(m.host).rejects.toThrow('bad-host')
  expect(m.seen).toHaveLength(2)
})

test('the host passes on why it refuses', async () => {
  const host = await meet(as(eve, null), as(ada, both), { admit: async () => ({ why: 'full' }) }).host
  if (!isKnown(host)) throw new Error(host.why)
  expect(await host.offer('x')).toEqual({ why: 'full' })
})

test('a changed message is refused, a repeated one is ignored', async () => {
  for (const n of [1, 2, 3, 4]) {
    const flip = (body: string, at: number) => {
      if (at !== n) return body
      const m = JSON.parse(body), field = m.box ? 'box' : 'e'
      return JSON.stringify({ ...m, [field]: m[field].slice(0, 30) + (m[field][30] === 'A' ? 'B' : 'A') + m[field].slice(31) })
    }
    const m = meet(as(can, both), as(ada, both), {}, flip)
    await expect(m.host.then((h) => (isKnown(h) ? h.offer('x') : h)), `message ${n}`).rejects.toThrow()
  }
  const m = meet(as(can, both), as(ada, both), {}, (b) => [b, b])
  const host = await m.host
  if (!isKnown(host)) throw new Error(host.why)
  expect(await host.offer('x')).toEqual({ sdp: 'answer to x' })
  await new Promise((r) => setTimeout(r, 50))
  expect(m.calls).toHaveLength(1)
})

test('garbage is ignored, silence gives up, and another protocol number says so', async () => {
  const h = answerGuest(() => as(ada, both), () => { throw new Error('must not answer') }, { admit: async () => null, answer: async () => '' })
  for (const body of ['', 'null', '[]', '{}', '{"t":"offer","box":"AAAA"}', '{"t":"knock"}', '{"t":"knock","p":1,"e":"x"}']) h.receive(body)
  await new Promise((r) => setTimeout(r, 30))
  await expect(meet(as(can, both), as(ada, both), {}, () => []).host).rejects.toThrow()
  const newer = (body: string, n: number) => (n === 1 ? JSON.stringify({ ...JSON.parse(body), p: 2 }) : body)
  expect(await meet(as(can, both), as(ada, both), {}, newer).host).toEqual({ why: 'version' })
})
