import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import type { GroupItem, GroupRecord } from '../shared/group'
import { GroupStore } from '../src/main/group-store'
import { GroupNode, createGroup, joinGroup } from '../src/renderer/src/lib/group/node'
import { FakeNetwork, type FakePc } from './fake-network'

export const SERVER = 'https://meet.example.com'
export const PATIENCE = 120
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const people: Person[] = []
afterEach(async () => {
  for (const p of people) p.node.close()
  await wait(30)
  for (const p of people.splice(0)) { p.store.close(); rmSync(p.dir, { recursive: true, force: true }) }
})

export class Person {
  node!: GroupNode
  shown = new Map<string, GroupItem & { sent: boolean }>()
  phases: string[] = []
  changed = () => {}
  patience = PATIENCE
  constructor(readonly name: string, public record: GroupRecord, readonly pc: FakePc, readonly store: GroupStore, readonly dir: string) { this.open() }
  /** Like starting Tincan again. */
  open() {
    this.node?.close()
    this.node = new GroupNode(this.record, { store: this.store, meeting: this.pc.meeting, rtc: this.pc.rtc, now: this.pc.now, patience: this.patience }, {
      state: (s) => { if (this.phases.at(-1) !== s.phase) this.phases.push(s.phase); this.changed() },
      items: (items, sent) => { for (const i of items) this.shown.set(i.id, { ...i, sent }) },
      record: (r) => { this.record = r },
      typing: () => {}
    })
    this.node.start()
  }
  get me() { return this.record.me }
  get state() { return this.node.state }
  say = (text: string) => this.node.write({ kind: 'msg', body: text })
  texts = async () => (await this.store.page(this.record.code.group, 0, 5000)).items.filter((i) => i.kind === 'msg').map((i) => i.body)
}
export async function person(name: string, record: GroupRecord, net: FakeNetwork, clock = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'tincan-node-'))
  const p = new Person(name, record, net.pc(clock), new GroupStore(dir, randomBytes(32)), dir)
  people.push(p)
  return p
}
export async function until(check: () => unknown, what: string, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(5)) if (await check()) return
  throw new Error(`timed out: ${what}; ${people.map((p) => `${p.name} ${p.state.phase} v${p.state.roster?.v} [${p.phases}]`).join('; ')}`)
}
export const phase = (p: Person, ...wanted: string[]) => until(() => wanted.includes(p.state.phase), `${p.name} ${wanted}`)
export const have = (who: Person[], ...texts: string[]) =>
  until(async () => { for (const p of who) if (JSON.stringify(await p.texts()) !== JSON.stringify(texts)) return false; return true },
    `${who.map((p) => p.name)} have ${texts.slice(0, 5)}`)

/** Ada starts the group and hosts, the others join with her code. */
export async function group(net: FakeNetwork, names = ['Ada', 'Can', 'Deniz'], clocks: number[] = []) {
  const ada = await person(names[0], await createGroup('Friends', SERVER), net, clocks[0])
  await phase(ada, 'hosting')
  const all = [ada]
  for (const [i, name] of names.slice(1).entries()) all.push(await person(name, await joinGroup(ada.record.code), net, clocks[i + 1]))
  for (const p of all.slice(1)) await phase(p, 'joined')
  await until(() => all.every((p) => p.state.roster?.members.length === names.length && p.state.online.length === names.length), 'everyone is in the list')
  return all
}
