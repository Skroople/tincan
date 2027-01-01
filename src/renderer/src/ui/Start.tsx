import { useState, type FormEvent, type ReactNode } from 'react'
import type { Account, Settings } from '../../../../shared/app'
import type { MemberId } from '../../../../shared/protocol'
import { decodeInvite, encodeInvite, type Invite } from '../lib/crypto'
import { createConversation, joinConversation } from '../lib/join'
import { ColourPicker } from './ColourPicker'
import { CopyCode } from './CopyCode'
import { morph } from './motion'
import { People, Person, colours } from './Room'

interface Props { name: string; hue: number | null; onProfile(part: Partial<Settings>): void; onEnter(account: Account): Promise<void> }
type Step =
  | { at: 'name' } | { at: 'choose' } | { at: 'join' } | { at: 'create' }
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

export function Start({ name, hue, onProfile, onEnter }: Props) {
  const [step, setStep] = useState<Step>({ at: name ? 'choose' : 'name' })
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
    const problem = await run(fields)
    setBusy(false)
    if (problem) setError(problem)
  }
  const join = async (invite: Invite, replace?: MemberId) => {
    const result = await joinConversation(invite, replace)
    if (result.ok) return onEnter(result.account)
    if ('full' in result) return go({ at: 'who', invite, people: result.full })
    return result.error
  }

  const problem = error && <p className="problem" role="alert">{error}</p>
  const back = <button type="button" className="quiet" onClick={() => go({ at: 'choose' })}>Back</button>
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
        <h1>Hi {name}. Do you have a code?</h1>
        <p>One of you starts the conversation and sends the other an invite code.</p>
        <div className="row">
          <button className="main" onClick={() => go({ at: 'join' })}>I have a code</button>
          <button onClick={() => go({ at: 'create' })}>Start a conversation</button>
          <button className="quiet" onClick={() => go({ at: 'name' })}>Change name or colour</button>
        </div>
      </div>
    )
  } else if (step.at === 'join') {
    content = (
      <form onSubmit={submit(async ({ code }) => {
        const invite = await decodeInvite(code)
        return invite ? join(invite) : 'That code is damaged or incomplete. Copy all of it and paste it again.'
      })}>
        <h1>Paste the invite code</h1>
        <label>Invite code<textarea name="code" rows={4} autoFocus spellCheck={false} placeholder="tincan1." /></label>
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
        <div className="row"><button className="main" disabled={busy}>Start</button>{back}</div>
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

  return <Frame you={typed.trim()} youHue={shade} them="Them" themHue={250} themNote="Not joined yet">{content}</Frame>
}
