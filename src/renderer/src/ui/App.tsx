import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { DEFAULT_SETTINGS, type Account, type PlatformInfo, type Settings, type UpdateState } from '../../../../shared/app'
import type { GroupRecord } from '../../../../shared/group'
import { encodeInvite } from '../lib/crypto'
import { GroupSession } from '../lib/group/session'
import { Session } from '../lib/session'
import { ChatMenu } from './ChatMenu'
import { Conversation } from './Conversation'
import { Group } from './Group'
import { GroupSettings } from './GroupSettings'
import { morph } from './motion'
import { SettingsPanel } from './SettingsPanel'
import { Start, type FirstStep } from './Start'

/** Holds every chat. All of them stay connected, and a call goes on, whichever one is open. */
export function App() {
  const [platform, setPlatform] = useState<PlatformInfo | null>(null)
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [two, setTwo] = useState<Session | null>(null)
  const [groups, setGroups] = useState<GroupSession[]>([])
  const [open, setOpen] = useState(() => localStorage.getItem('open') ?? '')
  /** Set while something new is being started. */
  const [adding, setAdding] = useState<FirstStep | null>(null)
  const [dialog, setDialog] = useState<'settings' | 'group' | null>(null)
  const [keyProblem, setKeyProblem] = useState<string | null>(null)
  const [update, setUpdate] = useState<UpdateState>({ state: 'none' })

  useEffect(() => {
    void (async () => {
      const [info, saved, account, records] = await Promise.all([
        window.tincan.platform(), window.tincan.loadSettings(), window.tincan.loadAccount(),
        window.tincan.groups.list().catch((error) => { console.warn('groups', error); return [] })
      ])
      setSettings(saved)
      setKeyProblem(await window.tincan.setHotkeys(saved.hotkeys))
      if (account) setTwo(await Session.open(account, saved))
      // One group that does not open must not keep the rest of the app closed.
      const opened = await Promise.allSettled(records.map((r) => GroupSession.open(r, saved)))
      setGroups(opened.flatMap((o) => (o.status === 'fulfilled' ? [o.value] : [])))
      setPlatform(info)
    })()
  }, [])
  useEffect(() => window.tincan.onUpdate(setUpdate), [])
  useEffect(() => window.tincan.onHotkey(({ name, down }) => {
    // A group first: the two-person chat may only be ringing meanwhile.
    const session = groups.find((g) => g.state.call.phase !== 'idle') ?? (two && two.state.phase !== 'idle' ? two : null)
    if (name === 'talk') session?.act({ a: 'hold', down })
    else if (down) session?.act({ a: name === 'mute' ? 'toggle-mute' : 'toggle-deafen' })
  }), [two, groups])

  const show = (id: string) => {
    localStorage.setItem('open', id)
    morph(() => { setOpen(id); setAdding(null); setDialog(null) })
  }
  useEffect(() => {
    const clicked = (e: Event) => show((e as CustomEvent<string>).detail)
    window.addEventListener('open-chat', clicked)
    return () => window.removeEventListener('open-chat', clicked)
  }, [])

  const change = (part: Partial<Settings>) => {
    const next = { ...settings, ...part }
    setSettings(next)
    void window.tincan.saveSettings(next)
    two?.applySettings(next)
    for (const group of groups) group.applySettings(next)
    if ('name' in part || 'hue' in part) void two?.saveProfile()
    if (part.hotkeys) void window.tincan.setHotkeys(next.hotkeys).then(setKeyProblem)
  }
  const enter = async (account: Account) => {
    await window.tincan.saveAccount(account)
    setTwo(await Session.open(account, settings))
    show('two')
  }
  const leaveTwo = async () => {
    two?.close()
    await window.tincan.saveAccount(null)
    morph(() => { setTwo(null); setDialog(null) })
  }
  const addGroup = async (record: GroupRecord) => {
    await window.tincan.groups.save(record)
    const session = await GroupSession.open(record, settings)
    setGroups((all) => [...all, session])
  }
  const leaveGroup = async (group: GroupSession) => {
    await group.leave()
    morph(() => { setGroups((all) => all.filter((g) => g !== group)); setDialog(null) })
  }

  const chats = useMemo(() => [...(two ? [two] : []), ...groups], [two, groups])
  const chat = chats.find((c) => c.id === open) ?? chats[0]
  const group = chat instanceof GroupSession ? chat : null

  if (!platform) return null
  const menu = chat && (
    <ChatMenu chats={chats} open={chat} onOpen={show} onNew={(step) => morph(() => setAdding(step))}
      onGroupSettings={group ? () => setDialog('group') : undefined} />
  )
  return (
    <>
      {two && (adding || chat !== two) && <CallBar session={two} onShow={() => show('two')} />}
      {groups.map((g) => (adding || chat !== g) && <GroupCallBar key={g.id} session={g} onShow={() => show(g.id)} />)}
      {!chat || adding ? (
        <Start first={adding ?? 'choose'} name={settings.name} hue={settings.hue} two={!!two} groups={groups} onProfile={change} onEnter={enter}
          onGroup={addGroup} onOpen={show} onLeaveGroup={leaveGroup} onAdding={setAdding} onBack={chat && (() => morph(() => setAdding(null)))} />
      ) : group ? (
        <Group key={group.id} session={group} settings={settings} platform={platform} menu={menu} update={update}
          onSettings={change} onOpenSettings={() => setDialog('settings')} onLeave={() => leaveGroup(group)} />
      ) : (
        <Conversation session={two!} settings={settings} platform={platform} menu={menu} update={update}
          onSettings={change} onOpenSettings={() => setDialog('settings')} onLeave={leaveTwo} />
      )}
      {dialog === 'settings' && chat && (
        <SettingsPanel settings={settings} platform={platform} keyProblem={keyProblem} hue={settings.hue ?? chat.hueOf(chat.state.me)} onSettings={change}
          onClose={() => setDialog(null)} two={group ? undefined : {
            onLeave: leaveTwo, invite: async () => { const a = await window.tincan.loadAccount(); return a ? encodeInvite(a) : '' }
          }} />
      )}
      {dialog === 'group' && group && <GroupSettings session={group} limit={settings.videoLimit} onLimit={(videoLimit) => change({ videoLimit })} onLeave={() => leaveGroup(group)} onClose={() => setDialog(null)} />}
    </>
  )
}

/** The two-person call while another chat is open. */
function CallBar({ session, onShow }: { session: Session; onShow(): void }) {
  const { phase } = useSyncExternalStore(session.subscribe, () => session.state)
  if (phase === 'idle') return null
  const ringing = phase === 'ringing'
  return (
    <div className="call-bar" role={ringing ? 'alertdialog' : 'status'} aria-label="Call">
      <span>{ringing ? `${session.name} is calling` : `In a call with ${session.name}`}</span>
      {ringing ? (
        <>
          <button className="main" onClick={() => { session.acceptCall(); onShow() }}>Answer</button>
          <button onClick={() => session.declineCall()}>Decline</button>
        </>
      ) : <button onClick={onShow}>Show</button>}
    </div>
  )
}

/** The group call this person is in, while another chat is open. */
function GroupCallBar({ session, onShow }: { session: GroupSession; onShow(): void }) {
  const { call } = useSyncExternalStore(session.subscribe, () => session.state)
  if (call.phase === 'idle') return null
  return (
    <div className="call-bar" role="status" aria-label="Call">
      <span>In a call in {session.name}</span>
      <button onClick={onShow}>Show</button>
    </div>
  )
}
