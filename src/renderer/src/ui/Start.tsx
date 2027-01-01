import { useState, type FormEvent, type ReactNode } from 'react'
import type { Account, Settings } from '../../../../shared/app'
import { DEFAULT_MEETING, MAX_GROUP_NAME, type GroupCode, type GroupRecord } from '../../../../shared/group'
import type { MemberId } from '../../../../shared/protocol'
import { encodeInvite, serverAddress, type Invite } from '../lib/crypto'
import { decodeCode, encodeGroupCode } from '../lib/group/identity'
import { createGroup, joinGroup } from '../lib/group/node'
import type { GroupSession } from '../lib/group/session'
import { createConversation, joinConversation } from '../lib/join'
import { ColourPicker } from './ColourPicker'
import { CopyCode } from './CopyCode'
import { morph } from './motion'
import { People, Person, colours } from './Room'

export type FirstStep = 'choose' | 'group' | 'join'
interface Props {
  first: FirstStep; name: string; hue: number | null
  /** Whether there is a two-person chat already. The app keeps one. */
  two: boolean; groups: GroupSession[]
  onProfile(part: Partial<Settings>): void; onEnter(account: Account): Promise<void>
  onGroup(record: GroupRecord): Promise<void>; onLeaveGroup(group: GroupSession): Promise<void>; onOpen(id: string): void
  /** Keeps these steps on the screen although there is a chat now. */
  onAdding(step: FirstStep): void
  /** Only when there is a chat to go back to. */
  onBack?(): void
}
type Step =
  | { at: 'name' } | { at: 'choose' } | { at: 'more' } | { at: 'join' } | { at: 'create' }
  /** `own` asks for another meeting point. */
  | { at: 'group'; own?: boolean } | { at: 'group-code'; code: string; id: string } | { at: 'join-group'; code: GroupCode }
  | { at: 'who'; invite: Invite; people: { id: MemberId; name: string }[] }
  | { at: 'invite'; code: string; account: Account }

/** The same two tiles as the conversation, beside whatever there is to do first. */
export function Frame({ you, youHue, them, themHue, themNote, children }: {
  you: string; youHue: number | null; them: string; themHue: number; themNote?: string; children: ReactNode
}) {
  return (
    <main className="app start" data-layout="chat" style={colours(youHue, themHue)}>
      <section className="room" aria-hidden="true">
        <People>
          <Person side="you" name={you || 'You'} note={you && 'You'} />
          <Person side="them" name={them} note={themNote} />
        </People>
      </section>
      <section className="form"><div className="step">{children}</div></section>
    </main>
  )
}

const failed = (error: unknown) => {
  console.warn('start', error)
  return 'This could not be saved on your computer. Check that there is free space, then try again.'
}

export function Start({ first, name, hue, two, groups, onProfile, onEnter, onGroup, onLeaveGroup, onOpen, onAdding, onBack }: Props) {
  const [step, setStep] = useState<Step>({ at: name ? first : 'name' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [typed, setTyped] = useState(name)
  const [shade, setShade] = useState(hue)

  const go = (next: Step) => { morph(() => { setError(''); setStep(next) }) }
  const submit = (run: (fields: Record<string, string>) => Promise<string | void> | string | void) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const fields = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
    setBusy(true)
    setError('')
    const problem = await (async () => run(fields))().catch(failed)
    setBusy(false)
    if (problem) setError(problem)
  }
  const joinTheGroup = async (code: GroupCode) => {
    const old = groups.find((g) => g.id === code.group)
    // It never got in, so there is nothing to keep.
    if (old) await onLeaveGroup(old)
    await onGroup(await joinGroup(code))
    onOpen(code.group)
  }
  const join = async (invite: Invite, replace?: MemberId) => {
    const result = await joinConversation(invite, replace)
    if (result.ok) return onEnter(result.account)
    if ('full' in result) return go({ at: 'who', invite, people: result.full })
    return result.error
  }

  const problem = error && <p className="problem" role="alert">{error}</p>
  const backTo = (at: 'choose' | 'more' | 'join') => <button type="button" className="quiet" onClick={() => go({ at })}>Back</button>
  const back = onBack ? <button type="button" className="quiet" onClick={onBack}>Back</button> : backTo('choose')
  let content: ReactNode

  if (step.at === 'name') {
    content = (
      <form onSubmit={submit(({ name }) => {
        if (!name.trim()) return 'Type a name first.'
        onProfile({ name: name.trim(), hue: shade })
        go({ at: 'choose' })
      })}>
        <h1>What should they call you?</h1>
        <p>Just a name. There is no account, and you can change it later.</p>
        <label>Your name<input name="name" value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={32} autoFocus autoComplete="off" /></label>
        <ColourPicker hue={shade ?? 150} onPreview={setShade} onPick={setShade} />
        {problem}
        <div className="row"><button className="main">Continue</button></div>
      </form>
    )
  } else if (step.at === 'choose') {
    content = (
      <div>
        <h1>Hi {name}. Start a group or join one.</h1>
        <p>A group has up to 6 people. One of your computers hosts it, so there is nothing to pay or set up.</p>
        <div className="row">
          <button className="main" onClick={() => go({ at: 'group' })}>Start a group</button>
          <button onClick={() => go({ at: 'join' })}>I have a code</button>
        </div>
        <div className="row others">
          <button className="quiet" onClick={() => go({ at: 'name' })}>Change name or colour</button>
          <button className="quiet" onClick={() => go({ at: 'more' })}>More options</button>
        </div>
      </div>
    )
  } else if (step.at === 'more') {
    content = (
      <div>
        <h1>More options</h1>
        <p>Members of a group find each other through a small meeting point, which never sees your messages. You can use your own.</p>
        <div className="row"><button onClick={() => go({ at: 'group', own: true })}>Group with another meeting point</button></div>
        <p>A conversation for two keeps its messages on your own server, so neither computer has to be on.</p>
        <div className="row">
          <button disabled={two} onClick={() => go({ at: 'create' })}>Start a two-person conversation</button>
          {backTo('choose')}
        </div>
      </div>
    )
  } else if (step.at === 'group') {
    content = (
      <form onSubmit={submit(async ({ title, server }) => {
        if (!title.trim()) return 'Type a name for the group first.'
        const address = step.own ? serverAddress(server) : DEFAULT_MEETING
        if (!address) return 'That is not a valid address. It looks like tincan.yourname.workers.dev.'
        const record = await createGroup(title, address)
        onAdding('group')
        await onGroup(record)
        go({ at: 'group-code', code: await encodeGroupCode(record.code), id: record.code.group })
      })}>
        <h1>Start a group</h1>
        <label>Group name<input name="title" maxLength={MAX_GROUP_NAME} autoFocus autoComplete="off" /></label>
        {step.own && <label>Meeting point<input name="server" spellCheck={false} placeholder="tincan.yourname.workers.dev" /></label>}
        <p>Your computer hosts the group, so your friends can connect while Tincan is open here. Members can see each other's IP address, so invite only people you know.</p>
        {problem}
        <div className="row"><button className="main" disabled={busy}>Start</button>{step.own ? backTo('more') : back}</div>
      </form>
    )
  } else if (step.at === 'group-code') {
    content = (
      <div>
        <h1>Send your friends this code</h1>
        <CopyCode code={step.code} />
        <p>They can join while Tincan is open on this computer.</p>
        <div className="row"><button className="main" onClick={() => onOpen(step.id)}>Open the group</button></div>
      </div>
    )
  } else if (step.at === 'join-group') {
    content = (
      <div>
        <h1>Join this group?</h1>
        <p>Members can see each other's IP address. Join only people you know.</p>
        {problem}
        <div className="row">
          <button className="main" autoFocus disabled={busy} onClick={async () => {
            setBusy(true)
            setError('')
            try { await joinTheGroup(step.code) } catch (error) {
              setError(failed(error))
              setBusy(false)
            }
          }}>Join</button>
          {backTo('join')}
        </div>
      </div>
    )
  } else if (step.at === 'join') {
    content = (
      <form onSubmit={submit(async ({ code }) => {
        const found = await decodeCode(code)
        if (!found) return 'That code is damaged or incomplete. Copy all of it and paste it again.'
        if (found.kind === 'two') {
          return two ? 'You already have a two-person conversation. Sign out of it in its settings first.' : join(found.invite)
        }
        const known = groups.find((g) => g.id === found.code.group)
        if (known?.state.roster) return onOpen(known.id)
        go({ at: 'join-group', code: found.code })
      })}>
        <h1>Paste the invite code</h1>
        <label>Invite code<textarea name="code" rows={4} autoFocus spellCheck={false} /></label>
        {problem}
        <div className="row"><button className="main" disabled={busy}>Join</button>{back}</div>
      </form>
    )
  } else if (step.at === 'create') {
    content = (
      <form onSubmit={submit(async ({ server, key }) => {
        const made = await createConversation(server, key)
        if ('error' in made) return made.error
        const result = await joinConversation(made.invite)
        if (!result.ok) return 'error' in result ? result.error : 'That did not work. Try again.'
        go({ at: 'invite', code: await encodeInvite(made.invite), account: result.account })
      })}>
        <h1>Start a conversation</h1>
        <p>You need your own Tincan server. The readme shows how to set up a free one.</p>
        <label>Server address<input name="server" autoFocus spellCheck={false} placeholder="tincan.yourname.workers.dev" /></label>
        <label>Setup key<input name="key" type="password" autoComplete="off" /></label>
        {problem}
        <div className="row"><button className="main" disabled={busy}>Start</button>{backTo('more')}</div>
      </form>
    )
  } else if (step.at === 'who') {
    content = (
      <div>
        <h1>Which one are you?</h1>
        <p>Two people are already in this conversation. Choosing a name moves that person to this device and signs the old one out.</p>
        {problem}
        <div className="row">
          {step.people.map((p) => (
            <button key={p.id} disabled={busy} onClick={async () => {
              setBusy(true)
              const failed = await join(step.invite, p.id)
              setBusy(false)
              if (failed) setError(failed)
            }}>{p.name}</button>
          ))}
          {back}
        </div>
      </div>
    )
  } else {
    content = (
      <div>
        <h1>Send them this code</h1>
        <p>Anyone with the code can read this conversation, so send it privately. Keep a copy: it is the only way back in if you lose this device.</p>
        <CopyCode code={step.code} />
        <div className="row"><button className="main" onClick={() => onEnter(step.account)}>Open the conversation</button></div>
      </div>
    )
  }

  return <Frame you={typed.trim()} youHue={shade} them={['create', 'who', 'invite'].includes(step.at) ? 'Them' : 'Friends'} themHue={250} themNote="Not here yet">{content}</Frame>
}
