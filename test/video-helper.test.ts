import { PassThrough } from 'node:stream'
import { expect, test } from 'vitest'
import { VideoHelper, type Program } from '../src/main/video'

/** A made-up helper program. `said` is what Tincan told it. */
class Fake implements Program {
  stdin = new PassThrough()
  stdout = new PassThrough()
  said: Record<string, unknown>[] = []
  ended = false
  private over = () => {}
  constructor() {
    this.stdin.on('data', (d) => { for (const line of String(d).split('\n')) if (line) this.said.push(JSON.parse(line)) })
    this.stdin.on('end', () => this.die())
  }
  once(_: 'close', then: () => void) { this.over = then; return this }
  say(answer: object) { this.stdout.write(JSON.stringify(answer) + '\n') }
  die() { this.ended = true; this.over() }
}
const soon = () => new Promise((r) => setTimeout(r, 5))

function setUp() {
  const programs: Fake[] = [], limited: object[] = []
  const helper = new VideoHelper(() => { const p = new Fake(); programs.push(p); return p }, (e) => limited.push(e))
  return { helper, programs, limited }
}

test('starts the program at the first join, and gives back its answer', async () => {
  const { helper, programs } = setUp()
  helper.limit(20)
  helper.lines('g', 'ada', ['can', null])
  expect(programs).toHaveLength(0)
  const answer = helper.join('g', 'ada', 'offer', true)
  await soon()
  const [program] = programs
  expect(program.said).toEqual([
    { do: 'limit', mbps: 20 }, { do: 'lines', room: 'g', id: 'ada', lines: ['can', null] }, { n: 1, do: 'join', room: 'g', id: 'ada', sdp: 'offer', local: true }
  ])
  program.say({ n: 1, sdp: 'answer' })
  expect(await answer).toBe('answer')
})

test('an answer in pieces is put together, and an error is passed on', async () => {
  const { helper, programs, limited } = setUp()
  const one = helper.join('g', 'ada', 'x', false), two = helper.join('g', 'can', 'y', false)
  programs[0].stdout.write('{"n":2,"err')
  await soon()
  programs[0].stdout.write('or":"no"}\n{"room":"g","limited":true}\n{"n":1,"sdp":"a"}\n')
  await expect(two).rejects.toThrow('no')
  expect(await one).toBe('a')
  expect(limited).toEqual([{ room: 'g', limited: true }])
})

test('after a crash the open requests fail, and the next join starts it again with everything it knew', async () => {
  const { helper, programs } = setUp()
  const open = helper.join('g', 'ada', 'x', false)
  helper.screen('g', 'can')
  helper.lines('g', 'ada', ['can'])
  helper.lines('g', 'can', ['ada'])
  helper.leave('g', 'can')
  programs[0].die()
  await expect(open).rejects.toThrow()
  void helper.join('g', 'ada', 'x', false).catch(() => {})
  await soon()
  expect(programs[1].said.slice(0, -1)).toEqual([
    { do: 'limit', mbps: 0 }, { do: 'lines', room: 'g', id: 'ada', lines: ['can'] }, { do: 'screen', room: 'g', id: 'can' }
  ])
})

test('ends the program with the last call', async () => {
  const { helper, programs } = setUp()
  void helper.join('g', 'ada', 'x', false).catch(() => {})
  void helper.join('h', 'ada', 'x', false).catch(() => {})
  helper.close('g')
  await soon()
  expect(programs[0].ended).toBe(false)
  helper.close('h')
  await soon()
  expect(programs[0].ended).toBe(true)
  helper.stop()
})

test('a program that cannot start fails the request', async () => {
  const helper = new VideoHelper(() => { throw new Error('blocked') }, () => {})
  await expect(helper.join('g', 'ada', 'x', false)).rejects.toThrow('blocked')
})
