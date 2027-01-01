import { useEffect, useState } from 'react'
import { DEFAULT_SETTINGS, type Account, type PlatformInfo, type Settings } from '../../../../shared/app'
import { Session } from '../lib/session'
import { Conversation } from './Conversation'
import { morph } from './motion'
import { Start } from './Start'

export function App() {
  const [platform, setPlatform] = useState<PlatformInfo | null>(null)
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [session, setSession] = useState<Session | null>(null)
  const [keyProblem, setKeyProblem] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      const [info, saved, account] = await Promise.all([
        window.tincan.platform(), window.tincan.loadSettings(), window.tincan.loadAccount()
      ])
      setSettings(saved)
      setKeyProblem(await window.tincan.setHotkeys(saved.hotkeys))
      if (account) setSession(await Session.open(account, saved))
      setPlatform(info)
    })()
  }, [])

  const change = (part: Partial<Settings>) => {
    const next = { ...settings, ...part }
    setSettings(next)
    void window.tincan.saveSettings(next)
    session?.applySettings(next)
    if ('name' in part || 'hue' in part) void session?.saveProfile()
    if (part.hotkeys) void window.tincan.setHotkeys(next.hotkeys).then(setKeyProblem)
  }
  const enter = async (account: Account) => {
    await window.tincan.saveAccount(account)
    const opened = await Session.open(account, settings)
    morph(() => setSession(opened))
  }
  const leave = async () => {
    session?.close()
    await window.tincan.saveAccount(null)
    morph(() => setSession(null))
  }

  if (!platform) return null
  if (!session) return <Start name={settings.name} hue={settings.hue} onProfile={change} onEnter={enter} />
  return (
    <Conversation
      session={session} settings={settings} platform={platform} keyProblem={keyProblem}
      onSettings={change} onLeave={leave}
    />
  )
}
