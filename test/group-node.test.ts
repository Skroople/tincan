import { expect, test } from 'vitest'
import { newItemId, signItem } from '../src/renderer/src/lib/group/identity'
import { betterHost, createGroup, joinGroup } from '../src/renderer/src/lib/group/node'
import { FakeNetwork } from './fake-network'
import { PATIENCE, SERVER, group, have, person, phase, until, wait } from './group-people'

test('the creator hosts, five friends join with the code, and everyone reads everyone', async () => {
  const net = new FakeNetwork()
  const all = await group(net, ['Ada', 'Can', 'Deniz', 'Ece', 'Filiz', 'Gül'])
  const texts: string[] = []
  for (const p of all) { texts.push(`from ${p.name}`); await p.say(`from ${p.name}`); await have(all, ...texts) }
  await until(() => [...all[3].shown.values()].every((i) => i.sent), 'sent marks')
  expect(all.map((p) => p.state.host)).toEqual(all.map(() => all[0].me))
  // Everyone has left the meeting point except the host.
  expect(net.group(all[0].record.code.group)).toHaveLength(1)

  const late = await person('Seventh', await joinGroup(all[0].record.code), net)
  await phase(late, 'full')
  expect(all[0].state.roster!.members).toHaveLength(6)
})

test('five people who join at the same moment all get in quickly', async () => {
  const net = new FakeNetwork()
  const ada = await person('Ada', await createGroup('Friends', SERVER), net)
  await phase(ada, 'hosting')
  const others = await Promise.all(['B', 'C', 'D', 'E', 'F'].map(async (n) => person(n, await joinGroup(ada.record.code), net)))
  const t = Date.now()
  await until(() => others.every((p) => p.state.online.length === 6 && p.state.roster?.members.length === 6), 'all six')
  expect(Date.now() - t).toBeLessThan(PATIENCE * 2)
})

test('a newcomer waits while someone else hosts, and gets in when the creator hosts', async () => {
  const net = new FakeNetwork()
  const [ada, can] = await group(net, ['Ada', 'Can'])
  ada.node.close()
  await phase(can, 'nobody')
  await can.node.host()
  const ece = await person('Ece', await joinGroup(ada.record.code), net)
  await phase(ece, 'nobody')
  await wait(PATIENCE)
  expect(can.state.roster!.members).toHaveLength(2)
  can.node.stopHosting()
  await ada.open()
  await phase(ada, 'hosting')
  await phase(ece, 'joined')
})

test('a new member reads the earlier messages, edits and reactions', async () => {
  const net = new FakeNetwork()
  const [ada, can] = await group(net, ['Ada', 'Can'])
  const first = await ada.say('first')
  await ada.node.write({ kind: 'msg', id: first.id, body: 'first, edited' })
  await have([can], 'first, edited')
  await can.node.write({ kind: 'react', target: first.id, body: '["👍"]' })
  const ece = await person('Ece', await joinGroup(ada.record.code), net)
  await have([ece], 'first, edited')
  await until(() => ece.shown.has(`r:${first.id}:${can.me}`), 'reaction')
})

test('a message written while nobody hosts is sent when someone does', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await group(net)
  ada.node.close()
  await phase(can, 'nobody')
  const early = await can.say('anyone here?')
  expect(can.shown.get(early.id)?.sent).toBe(false)
  await phase(deniz, 'nobody')
  await deniz.node.host()
  await have([can, deniz], 'anyone here?')
  await until(() => can.shown.get(early.id)?.sent, 'sent mark')
  expect(await can.store.unsent(can.record.code.group)).toEqual([])
  expect((await deniz.store.items(can.record.code.group, [early.id]))[0].at).toBe(early.at)
})

test('after a change of host, everyone has everything', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await group(net)
  deniz.node.close()
  await wait(20)
  await can.say('while Deniz was away')
  await have([ada, can], 'while Deniz was away')
  ada.node.close()
  await phase(can, 'nobody')
  await can.node.host()
  deniz.open()
  await have([deniz], 'while Deniz was away')
  expect(deniz.state.host).toBe(can.me)
})

test('an edit and a reaction made on different PCs while apart both arrive everywhere', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await group(net)
  const m = await can.say('helo')
  await have([ada, can, deniz], 'helo')
  ada.node.close()
  await phase(can, 'nobody')
  await phase(deniz, 'nobody')
  await can.node.write({ kind: 'msg', id: m.id, body: 'hello' })
  await deniz.node.write({ kind: 'react', target: m.id, body: '["👍"]' })
  ada.open()
  await have([ada, can, deniz], 'hello')
  await until(() => [ada, can].every((p) => p.shown.has(`r:${m.id}:${deniz.me}`)), 'reaction')
  const final = await deniz.store.items(ada.record.code.group, [m.id])
  expect(final[0]).toMatchObject({ v: 2, at: m.at })
})

test('the creator hosts on opening, but not when someone else already does or the setting is off', async () => {
  const net = new FakeNetwork()
  const [ada, can] = await group(net, ['Ada', 'Can'])
  ada.node.close()
  await phase(can, 'nobody')
  await can.node.host()
  ada.open()
  await phase(ada, 'joined')
  expect(ada.state.host).toBe(can.me)
  // Having lost its host, it waits for somebody to press the button.
  can.node.stopHosting()
  await phase(ada, 'nobody')
  await wait(PATIENCE * 2)
  expect([ada.state.phase, can.state.phase]).toEqual(['nobody', 'nobody'])
  ada.record = { ...ada.record, autoHost: false }
  ada.phases = []
  ada.open()
  await phase(ada, 'nobody')
  await wait(PATIENCE)
  expect(ada.phases).not.toContain('hosting')
  expect(can.phases.filter((p) => p === 'hosting')).toHaveLength(1)
})

test('two hosts at the same moment: everyone ends at the creator, and no message is lost', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await group(net)
  ada.node.close()
  await phase(can, 'nobody')
  await phase(deniz, 'nobody')
  await can.say('before')
  ada.open()
  await can.node.host()
  const sent = ['before']
  for (const p of [can, deniz, ada]) { await p.say(`during, ${p.name}`); sent.push(`during, ${p.name}`) }
  await until(() => [ada, can, deniz].every((p) => p.state.host === ada.me), 'one host')
  await until(async () => (await Promise.all([ada, can, deniz].map((p) => p.texts()))).every((t) => sent.every((s) => t.includes(s)) && t.length === 4), 'all messages')
  const [a, b, c] = await Promise.all([ada, can, deniz].map((p) => p.texts()))
  expect(b).toEqual(a)
  expect(c).toEqual(a)
})

test('two hosts at the same moment without the creator: everyone ends at the lowest id', async () => {
  const net = new FakeNetwork()
  const [ada, ...others] = await group(net, ['Ada', 'Can', 'Deniz', 'Ece'])
  ada.node.close()
  for (const p of others) await phase(p, 'nobody')
  await Promise.all([others[0].node.host(), others[1].node.host()])
  const winner = [others[0].me, others[1].me].sort()[0]
  await until(() => others.every((p) => p.state.host === winner && ['joined', 'hosting'].includes(p.state.phase)), 'one host')
  expect(betterHost(others[0].me, others[1].me, ada.me)).toBe(winner)
  expect(betterHost(ada.me, winner, ada.me)).toBe(ada.me)
})

test('a removed member is cut off at once, and refused when they come back', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await group(net)
  await can.say('from Can')
  await have([ada, deniz], 'from Can')
  const old = ada.record.code
  await ada.node.remove(can.me)
  await phase(can, 'removed')
  await until(() => deniz.state.roster!.removed.includes(can.me) && !deniz.state.online.includes(can.me), 'Deniz knows')
  expect(ada.record.code.secret).not.toBe(old.secret)
  // Someone who missed the message and still has the old list.
  can.record = { ...can.record, removed: false, roster: { ...can.record.roster! } }
  can.open()
  await phase(can, 'removed')
  await expect(can.say('let me in')).rejects.toThrow()
  // A new identity with the old code.
  const again = await person('Can again', await joinGroup(old), net)
  await phase(again, 'stranger')
  // Their messages stay, also for someone who joins later.
  const ece = await person('Ece', await joinGroup(ada.record.code), net)
  await have([ada, deniz, ece], 'from Can')
})

test('a member who was offline during a removal learns of it and refuses them too', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await group(net)
  deniz.node.close()
  can.node.close()
  await wait(20)
  await ada.node.remove(can.me)
  deniz.open()
  await until(() => deniz.state.roster!.removed.includes(can.me), 'Deniz knows')
  ada.node.close()
  await phase(deniz, 'nobody')
  await deniz.node.host()
  can.open()
  await phase(can, 'removed')
})

test('the creator can remove someone while another member hosts', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await group(net)
  ada.node.close()
  await phase(can, 'nobody')
  await can.node.host()
  ada.open()
  await phase(ada, 'joined')
  await phase(deniz, 'joined')
  await ada.node.remove(deniz.me)
  await phase(deniz, 'removed')
  await expect(can.node.remove(ada.me)).rejects.toThrow()
})

test('a host that vanishes is replaced by nobody, and connects again when it is back', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await group(net)
  ada.pc.cut()
  await phase(can, 'nobody')
  await phase(deniz, 'nobody')
  await wait(PATIENCE)
  expect(can.phases).not.toContain('hosting')
  await can.say('written alone')
  ada.pc.reconnect()
  await phase(can, 'joined')
  await have([ada, deniz], 'written alone')
})

test('a guest who knocks at a host that is just leaving does not wait for an answer', async () => {
  const net = new FakeNetwork()
  const [ada, can] = await group(net, ['Ada', 'Can'])
  can.patience = 60_000
  can.open()
  await phase(can, 'joined')
  // The direct connection is gone first. The meeting point still lists the host, who answers nobody any more.
  const host = net.sockets.find((s) => s.open && s.host)!
  host.events.message = () => {}
  for (const end of [...ada.pc.ends]) end.other.lost()
  await until(() => net.sockets.some((s) => s.open && !s.host), 'Can is at the meeting point')
  await wait(20)
  expect(can.state.phase).toBe('looking')
  ada.pc.cut()
  await phase(can, 'nobody')
})

test('a clock 5 hours ahead or behind, on a guest or the host, still gives the right order', async () => {
  const H = 3_600_000
  for (const clocks of [[0, 5 * H, -5 * H], [5 * H, 0, -5 * H]]) {
    const net = new FakeNetwork()
    const [ada, can, deniz] = await group(net, ['Ada', 'Can', 'Deniz'], clocks)
    await can.say('1')
    await have([ada, can, deniz], '1')
    await deniz.say('2')
    await have([ada, can, deniz], '1', '2')
    await ada.say('3')
    await have([ada, can, deniz], '1', '2', '3')
    // The clock jumps while offline.
    ada.node.close()
    await phase(can, 'nobody')
    can.pc.clock += 5 * H
    await can.say('4')
    await can.say('5')
    ada.open()
    await have([ada, can, deniz], '1', '2', '3', '4', '5')
    for (const i of can.shown.values()) expect(i.at).toBeLessThanOrEqual(Date.now() + 1000)
    await until(() => [...can.shown.values()].every((i) => i.sent), 'sent marks')
  }
})

test('messages written in the same millisecond keep their order', async () => {
  const net = new FakeNetwork()
  const [ada, can] = await group(net, ['Ada', 'Can'])
  const texts = Array.from({ length: 30 }, (_, i) => `m${i}`)
  await Promise.all(texts.map((t) => can.say(t)))
  await have([ada, can], ...texts)
})

test('a host cannot change or invent a message of someone else', async () => {
  const net = new FakeNetwork()
  const [ada, can, deniz] = await group(net)
  const m = await can.say('the truth')
  await have([deniz], 'the truth')
  const { group: id } = ada.record.code
  const now = Date.now()
  const invented = await signItem(ada.record.key, id, { id: newItemId(can.me), kind: 'msg', author: can.me, target: null, at: now, v: 1, body: 'invented', })
  const good = await signItem(ada.record.key, id, { id: newItemId(ada.me), kind: 'msg', author: ada.me, target: null, at: now, v: 1, body: 'my own' })
  const link = ada.node.links.get(deniz.me)!
  await link.send({ t: 'items', items: [{ ...m, v: 9, body: 'a lie' }, invented, null as never, good] })
  for (const junk of [null, 5, 'x', { t: 'items' }, { t: 'items', items: 5 }, { t: 'index' }, { t: 'days', days: [1] }, { t: 'roster', roster: {} }, { t: 'online', ids: 3 }, { t: 'have', ids: [null] }]) {
    await link.send(junk as never)
  }
  await have([deniz], 'the truth', 'my own')
  expect(deniz.state.phase).toBe('joined')
  await ada.say('still works')
  await have([deniz], 'the truth', 'my own', 'still works')
})

test('3,000 messages reach a new member in a few seconds, in messages that fit', async () => {
  const net = new FakeNetwork()
  const [ada] = await group(net, ['Ada', 'Can'])
  const { group: id } = ada.record.code
  const start = Date.now() - 40 * 86_400_000
  // Most of them on one day, which is the hard case.
  const items = await Promise.all(Array.from({ length: 3000 }, (_, i) => signItem(ada.record.key, id, {
    id: newItemId(ada.me), kind: 'msg', author: ada.me, target: null, at: start + (i < 500 ? i * 3_600_000 : 500 * 3_600_000 + i), v: 1, body: `message ${i} ${'ş'.repeat(i % 400)}`
  })))
  await ada.store.put(id, items, true)
  net.largest = 0
  const t = Date.now()
  const ece = await person('Ece', await joinGroup(ada.record.code), net)
  await until(async () => (await ece.texts()).length === 3000, '3,000 messages', 10_000)
  expect(Date.now() - t).toBeLessThan(10_000)
  expect(net.largest).toBeLessThan(200 * 1024 + 1024)
}, 20_000)

test('a call message reaches the other PC, and a PC without calls ignores it', async () => {
  const net = new FakeNetwork()
  const [ada, can] = await group(net, ['Ada', 'Can'])
  const nobody = { t: 'call' as const, people: [], lines: [null, null, null, null, null], video: false }
  void ada.node.links.get(can.me)!.send(nobody)
  await can.say('hi')
  await have([ada, can], 'hi')

  const got: unknown[] = []
  can.node.call = { message: (from, m) => got.push([from, m]), links: () => {} }
  void ada.node.links.get(can.me)!.send(nobody)
  await until(() => got.length, 'the call message')
  expect(got).toEqual([[ada.me, nobody]])
})
