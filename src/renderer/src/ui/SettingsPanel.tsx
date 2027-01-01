import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { HotkeyName, PlatformInfo, Settings } from '../../../../shared/app'
import { playEffect } from '../lib/effects'
import { Mic } from '../lib/mic'
import { ColourPicker } from './ColourPicker'
import { CopyCode } from './CopyCode'
import { Dialog } from './Dialog'
import { Choice } from './ScreenPicker'

interface Props {
  hue: number; settings: Settings; platform: PlatformInfo; keyProblem: string | null
  onSettings(part: Partial<Settings>): void; onClose(): void
  /** Only while the two-person chat is open. */
  two?: { onLeave(): Promise<void>; invite(): Promise<string> }
}
const LOWEST = -80
const PAGES = ['You', 'Voice', 'Sound and camera', 'Keys', 'App'] as const

export function SettingsPanel({ hue, settings, platform, keyProblem, onSettings, onClose, two }: Props) {
  const { name } = settings
  const [page, setPage] = useState<(typeof PAGES)[number]>('You')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [hearing, setHearing] = useState(false)
  const [problem, setProblem] = useState('')
  const [code, setCode] = useState('')
  const [autostart, setAutostart] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const mic = useRef<Mic | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const echo = useRef(new Audio())

  useEffect(() => {
    let closed = false
    const list = () => void navigator.mediaDevices.enumerateDevices().then(setDevices)
    Mic.start(settings).then((started) => {
      if (closed) return started.stop()
      mic.current = started
      started.allow(true)
      started.onLevel = ({ db, open }) => {
        bar.current?.style.setProperty('--level', String(Math.max(0, Math.min(1, (db - LOWEST) / -LOWEST))))
        bar.current?.toggleAttribute('data-open', open)
      }
      echo.current.srcObject = new MediaStream([started.track])
      list() // Device names are hidden until the microphone is allowed.
    }, () => { setProblem('Your microphone could not be opened. Check that Tincan is allowed to use it.'); list() })
    navigator.mediaDevices.addEventListener('devicechange', list)
    void window.tincan.autostart().then(setAutostart)
    return () => {
      closed = true
      mic.current?.stop()
      echo.current.pause()
      navigator.mediaDevices.removeEventListener('devicechange', list)
      void window.tincan.cancelCapture()
    }
  }, [])
  useEffect(() => { void mic.current?.update(settings).catch(() => setProblem('That microphone could not be opened.')) }, [settings])
  useEffect(() => {
    echo.current.volume = settings.outputVolume
    void echo.current.setSinkId(settings.speakerId).catch(() => {})
    if (hearing) void echo.current.play()
    else echo.current.pause()
  }, [hearing, settings.speakerId, settings.outputVolume])

  const device = (kind: MediaDeviceKind, label: string, key: 'micId' | 'speakerId' | 'cameraId') => {
    const list = devices.filter((d) => d.kind === kind && d.deviceId !== 'communications' && d.deviceId)
    return (
      <label>{label}
        <select value={settings[key]} onChange={(e) => onSettings({ [key]: e.target.value })}>
          {kind === 'videoinput' ? <option value="">Automatic</option> : <option value="default">System default</option>}
          {list.filter((d) => d.deviceId !== 'default').map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || 'Unnamed device'}</option>)}
        </select>
      </label>
    )
  }
  const slider = (label: string, key: 'inputVolume' | 'outputVolume' | 'effectsVolume', max: number, after?: () => void) => (
    <label>{label}<span className="value">{Math.round(settings[key] * 100)}%</span>
      <input type="range" min={0} max={max} step={0.01} value={settings[key]} onChange={(e) => onSettings({ [key]: Number(e.target.value) })} onPointerUp={after} />
    </label>
  )
  const talking = settings.micMode === 'push-to-talk'

  const keys = (names: HotkeyName[]) => (
    <>
      {keyProblem && <p className="problem" role="alert">{keyProblem}</p>}
      {names.map((n) => <KeyPicker key={n} name={n} settings={settings} onSettings={onSettings} />)}
    </>
  )
  const pages: Record<(typeof PAGES)[number], ReactNode> = {
    You: (
      <>
        <label>Name<input className="your-name" defaultValue={name} maxLength={32} onBlur={(e) => {
          const next = e.target.value.trim()
          if (next && next !== name) onSettings({ name: next })
          else e.target.value = name
        }} /></label>
        <ColourPicker hue={hue} onPick={(next) => onSettings({ hue: next })} />
        {two && <h2>Invite code</h2>}
        {two && <p>Anyone with this code can read the conversation. It is also your way back in after a reinstall.</p>}
        {two && (code ? <CopyCode code={code} /> : <button onClick={async () => setCode(await two.invite())}>Show invite code</button>)}
        {two && (leaving ? (
          <div className="row">
            <p>You can only come back with the invite code.</p>
            <button className="leave" onClick={two.onLeave}>Sign out</button>
            <button className="quiet" onClick={() => setLeaving(false)}>Cancel</button>
          </div>
        ) : <button className="quiet" onClick={() => setLeaving(true)}>Sign out on this device</button>)}
      </>
    ),
    Voice: (
      <>
        {problem && <p className="problem" role="alert">{problem}</p>}
        {device('audioinput', 'Microphone', 'micId')}
        {slider('Microphone volume', 'inputVolume', 2)}
        <Choice label="Send my voice" value={settings.micMode} options={[['voice', 'When I speak'], ['push-to-talk', 'While I hold a key']]}
          onChange={(micMode) => onSettings({ micMode })} />
        {talking && platform.holdToTalk && keys(['talk'])}
        {talking && platform.holdToTalk && !settings.hotkeys.talk && <p className="problem">Choose a push-to-talk key. Until then, nobody can hear you.</p>}
        {talking && !platform.holdToTalk && <p className="problem">This desktop (Wayland) hides held keys from apps. Use “When I speak” with a mute key, or sign in to an X11 session.</p>}
        <div className="meter" ref={bar}>
          <label>{talking ? 'Input level' : 'Input level, and how loud you must be'}
            {!talking && <span className="value">{settings.threshold} dB</span>}
            <span className="track">
              {!talking && <input type="range" min={LOWEST} max={0} step={1} value={settings.threshold} onChange={(e) => onSettings({ threshold: Number(e.target.value) })} />}
            </span>
          </label>
        </div>
        <label className="check"><input type="checkbox" checked={settings.noiseSuppression} onChange={(e) => onSettings({ noiseSuppression: e.target.checked })} />Reduce background noise</label>
        <label className="check"><input type="checkbox" checked={hearing} onChange={(e) => setHearing(e.target.checked)} />Play my microphone back to me (use headphones)</label>
      </>
    ),
    'Sound and camera': (
      <>
        {device('audiooutput', 'Speaker', 'speakerId')}
        {slider('Speaker volume', 'outputVolume', 1)}
        {slider('Sound effects', 'effectsVolume', 1, () => playEffect('message'))}
        {device('videoinput', 'Camera', 'cameraId')}
      </>
    ),
    Keys: (
      <>
        <p>These work while another app or a game is in front.</p>
        {keys(platform.holdToTalk ? ['talk', 'mute', 'deafen'] : ['mute', 'deafen'])}
        <p className="note">Mouse side buttons work too. {platform.os === 'windows' && 'Keys do not reach Tincan while an app running as administrator is in front.'}</p>
      </>
    ),
    App: (
      <>
        <label className="check"><input type="checkbox" checked={autostart} onChange={async (e) => setAutostart(await window.tincan.autostart(e.target.checked))} />Start Tincan with the computer</label>
        <label className="check"><input type="checkbox" checked={settings.notifications} onChange={(e) => onSettings({ notifications: e.target.checked })} />Show notifications</label>
        <p className="note">Version {platform.version}</p>
      </>
    )
  }

  return (
    <Dialog title="Settings" className="settings" onClose={onClose}>
      <nav aria-label="Settings pages">
        {PAGES.map((p) => <button key={p} aria-current={p === page ? 'page' : undefined} onClick={() => setPage(p)}>{p}</button>)}
      </nav>
      <section key={page} aria-label={page}>{pages[page]}</section>
    </Dialog>
  )
}

const KEY_LABELS: Record<HotkeyName, string> = { talk: 'Push to talk', mute: 'Mute', deafen: 'Deafen' }

function KeyPicker({ name, settings, onSettings }: { name: HotkeyName; settings: Settings; onSettings(part: Partial<Settings>): void }) {
  const [waiting, setWaiting] = useState(false)
  const set = (binding: Settings['hotkeys'][HotkeyName]) => onSettings({ hotkeys: { ...settings.hotkeys, [name]: binding } })
  return (
    <div className="key">
      <span>{KEY_LABELS[name]}</span>
      <button data-waiting={waiting} onClick={async (e) => {
        e.currentTarget.blur() // The chosen key must not also press this button.
        setWaiting(true)
        const binding = await window.tincan.captureHotkey()
        setWaiting(false)
        if (binding) set(binding)
      }}>{waiting ? 'Press a key, or Esc' : settings.hotkeys[name]?.label ?? 'Choose a key'}</button>
      {settings.hotkeys[name] && !waiting && <button className="quiet" onClick={() => set(null)}>Remove</button>}
    </div>
  )
}
