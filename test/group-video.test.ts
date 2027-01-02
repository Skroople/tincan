import { expect, test } from 'vitest'
import { Caller, callers3, hears, inCall, sorted } from './callers'
import { FakeNetwork } from './fake-network'
import { stopped } from './fake-video'
import { group, until, wait } from './group-people'

const sees = (c: Caller, ...others: Caller[]) =>
  until(() => JSON.stringify(c.sees) === JSON.stringify(sorted(...others)), `${c.p.name} sees ${others.map((o) => o.p.name)}, not ${c.sees.length}`)
const screenOf = (c: Caller, other: Caller | null) => until(() => c.screen === (other?.me ?? null), `${c.p.name} sees the screen of ${other?.p.name}`)

test('without a picture there is no video connection', async () => {
  const all = await callers3()
  await inCall(...all)
  await wait(30)
  for (const c of all) expect([c.video.ends.length, c.video.joins, c.call.state.video]).toEqual([0, 0, 'ready'])
})

test('everyone sees the right cameras', async () => {
  const all = (await group(new FakeNetwork(), ['Ada', 'Can', 'Deniz', 'Ece', 'Filiz', 'Gül'])).map((p) => new Caller(p))
  await inCall(...all)
  all[1].camera()
  for (const c of all) await sees(c, all[1])
  for (const c of all) if (c !== all[1]) c.camera()
  for (const c of all) await sees(c, ...all)
  expect(all[3].entry(all[1].me)).toMatchObject({ camera: true, screen: false })
  all[1].call.setCamera(null)
  all[0].call.setCamera(null)
  for (const c of all) await sees(c, ...all.slice(2))
  for (const c of all) expect(c.video.ends).toHaveLength(1)
})

test('a camera that is turned off is let go', async () => {
  const [ada, can] = await callers3()
  await inCall(ada, can)
  const first = can.camera(), second = can.camera()
  expect([stopped(first), stopped(second)]).toEqual([true, false])
  can.call.leave()
  expect(stopped(second)).toBe(true)
  const late = can.camera()
  expect(stopped(late)).toBe(true)
  expect(can.sees).toEqual([])
})

test('the shared screen and its sound reach everyone else', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  can.share()
  await screenOf(ada, can)
  await screenOf(deniz, can)
  await screenOf(can, can)
  expect([ada, can, deniz].map((c) => c.screenSound)).toEqual([`${can.me} screen`, null, `${can.me} screen`])
  expect(can.video.sent?.choice).toEqual({ height: 1080, fps: 60, sound: true })
  can.call.setScreen(null)
  await screenOf(ada, null)
  expect(ada.screenSound).toBeNull()
  ada.share()
  await screenOf(deniz, ada)
})

test('only one of two people who share at the same moment goes on', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  const streams = [can.share(), deniz.share()]
  await until(() => ada.screen && streams.filter(stopped).length === 1, 'one of them stops')
  await wait(50)
  const [on, off] = ada.screen === can.me ? [can, deniz] : [deniz, can]
  for (const c of [ada, can, deniz]) await screenOf(c, on)
  expect(off.log).toContain(`taken by ${on.me}`)
  expect(on.log.some((l) => l.startsWith('taken'))).toBe(false)
})

test('the host cannot take the screen from a guest', async () => {
  const [ada, can] = await callers3()
  await inCall(ada, can)
  can.share()
  await screenOf(ada, can)
  const mine = ada.share()
  await until(() => stopped(mine), 'refused')
  expect(ada.screen).toBe(can.me)
  expect(ada.log).toContain(`taken by ${can.me}`)
})

test('cameras send their large size only while there are few pictures', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  ada.camera()
  can.camera()
  await sees(deniz, ada, can)
  expect([ada.video.sent?.cameraLarge, can.video.sent?.cameraLarge]).toEqual([true, true])
  deniz.camera()
  await until(() => [ada, can, deniz].every((c) => c.video.sent?.cameraLarge === false), 'three cameras')
  deniz.call.setCamera(null)
  await until(() => ada.video.sent?.cameraLarge && can.video.sent?.cameraLarge, 'two again')
  deniz.share()
  await until(() => ada.video.sent?.cameraLarge === false && can.video.sent?.cameraLarge === false, 'a screen')
})

test('video comes back after the program stopped, and voices go on', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  can.camera()
  await sees(deniz, can)
  ada.video.crash()
  await sees(deniz)
  await hears(deniz, ada, can)
  await sees(deniz, can)
  await sees(ada, can)
  expect([ada, can, deniz].map((c) => c.phase)).toEqual(['in', 'in', 'in'])
})

test('when video cannot connect the camera goes off, and the next try starts again', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  ada.video.blocked = true
  const camera = can.camera()
  await until(() => can.call.state.video === 'failed', 'given up')
  expect(stopped(camera)).toBe(true)
  expect(can.log).toContain('video failed')
  expect(ada.video.joins).toBe(3)
  await hears(deniz, ada, can)
  expect(deniz.entry(can.me)!.camera).toBe(false)
  ada.video.blocked = false
  can.camera()
  await sees(deniz, can)
  expect(can.call.state.video).toBe('on')
})

test('the picture of someone who loses the network goes away and comes back', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  can.camera()
  can.share()
  await screenOf(deniz, can)
  can.p.pc.cut()
  can.rtc.cut()
  await sees(deniz)
  await screenOf(deniz, null)
  can.p.pc.reconnect()
  await sees(deniz, can)
  await screenOf(deniz, can)
})

test('a host who is not in the call passes video on', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  can.camera()
  await sees(ada, can)
  ada.call.leave()
  expect(ada.sees).toEqual([])
  deniz.camera()
  await sees(can, can, deniz)
  await sees(deniz, can, deniz)
  await ada.call.join()
  await sees(ada, can, deniz)
})

test('leaving, being removed and losing the host end the video', async () => {
  const [ada, can, deniz] = await callers3()
  await inCall(ada, can, deniz)
  const streams = [ada.camera(), can.camera(), deniz.camera()]
  await sees(deniz, ada, can, deniz)
  await ada.p.node.remove(can.me)
  await until(() => can.phase === 'idle' && !can.video.open, 'Can is out')
  await sees(deniz, ada, deniz)
  ada.p.node.stopHosting()
  await until(() => deniz.phase === 'idle' && !deniz.video.open && !ada.video.open, 'the call is over')
  expect(streams.map(stopped)).toEqual([true, true, true])
  expect(ada.video.rooms.size).toBe(0)
})

test('the program ends with the last person', async () => {
  const [ada, can] = await callers3()
  await inCall(ada, can)
  can.camera()
  await sees(ada, can)
  can.call.leave()
  ada.call.leave()
  await until(() => !ada.video.rooms.size, 'the room is closed')
})

test('an older host has voices only', async () => {
  const [a, c] = await group(new FakeNetwork(), ['Ada', 'Can'])
  const ada = new Caller(a, true, false), can = new Caller(c)
  await inCall(ada, can)
  expect(can.call.state.video).toBe('none')
  const camera = can.camera()
  expect(stopped(camera)).toBe(true)
  expect(can.video.ends).toHaveLength(0)
  expect(ada.call.state.video).toBe('none')
})
