import { globalShortcut, powerMonitor, systemPreferences } from 'electron'
import { UiohookKey, uIOhook, type UiohookKeyboardEvent, type UiohookMouseEvent } from 'uiohook-napi'
import type { Binding, HotkeyEvent, HotkeyName, Hotkeys } from '../../shared/app'

/** Wayland hides other apps' keys from the hook. The system shortcut service reports presses only. */
export const isWayland = process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland'

const KEY_NAMES = new Map<number, string>(Object.entries(UiohookKey).map(([name, code]) => [code as number, name]))
const MODIFIER = /^(Ctrl|Alt|Shift|Meta)/
const MOUSE_NAMES: Record<number, string> = { 3: 'Middle mouse', 4: 'Mouse 4', 5: 'Mouse 5' }
const MODIFIER_LABELS = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: process.platform === 'darwin' ? 'Cmd' : 'Win' }

type Press = UiohookKeyboardEvent | UiohookMouseEvent
let hotkeys: Hotkeys = { talk: null, mute: null, deafen: null }
let capture: ((binding: Binding | null) => void) | null = null
let running = false
const held = new Set<HotkeyName>()
let send: (event: HotkeyEvent) => void = () => {}

const spaced = (name: string) => name.replace(/([a-z])([A-Z0-9])/g, '$1 $2')

function toBinding(kind: Binding['kind'], code: number, e: Press): Binding | null {
  const name = kind === 'key' ? KEY_NAMES.get(code) : MOUSE_NAMES[code]
  if (!name) return null
  const alone = kind === 'key' && MODIFIER.test(name)
  const with_ = (on: boolean) => on && !alone
  const binding = { kind, code, ctrl: with_(e.ctrlKey), alt: with_(e.altKey), shift: with_(e.shiftKey), meta: with_(e.metaKey) }
  const modifiers = (['ctrl', 'alt', 'shift', 'meta'] as const).filter((m) => binding[m]).map((m) => MODIFIER_LABELS[m])
  return { ...binding, label: [...modifiers, spaced(name)].join(' + ') }
}

const modifiersHeld = (b: Binding, e: Press) =>
  (!b.ctrl || e.ctrlKey) && (!b.alt || e.altKey) && (!b.shift || e.shiftKey) && (!b.meta || e.metaKey)

function down(kind: Binding['kind'], code: number, e: Press) {
  if (capture) {
    const name = KEY_NAMES.get(code)
    if (kind === 'key' && code === UiohookKey.Escape) return finishCapture(null)
    // A modifier on its own is chosen when it is released, so combinations stay possible.
    if (kind === 'key' && name && MODIFIER.test(name)) return
    const binding = toBinding(kind, code, e)
    if (binding) finishCapture(binding)
    return
  }
  for (const [name, b] of Object.entries(hotkeys) as [HotkeyName, Binding | null][]) {
    // Holding a key repeats the press, so only the first one counts.
    if (b?.kind === kind && b.code === code && !held.has(name) && modifiersHeld(b, e)) {
      held.add(name)
      send({ name, down: true })
    }
  }
}

function up(kind: Binding['kind'], code: number, e: Press) {
  if (capture && kind === 'key') {
    const binding = toBinding(kind, code, e)
    if (binding && MODIFIER.test(KEY_NAMES.get(code) ?? '')) finishCapture(binding)
    return
  }
  for (const name of held) {
    const b = hotkeys[name]
    if (b?.kind === kind && b.code === code) release(name)
  }
}

function release(name: HotkeyName) {
  held.delete(name)
  send({ name, down: false })
}
const releaseAll = () => [...held].forEach(release)

function finishCapture(binding: Binding | null) {
  const done = capture
  capture = null
  done?.(binding)
  listenIfNeeded()
}

/** The hook sees every key on the system, so it runs only while something needs it. */
function listenIfNeeded(): string | null {
  const needed = !!capture || (!isWayland && Object.values(hotkeys).some(Boolean))
  if (needed === running) return null
  if (!needed) {
    uIOhook.stop()
    running = false
    releaseAll()
    return null
  }
  if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(true)) {
    return 'Allow Tincan in System Settings, Privacy & Security, Accessibility. Then restart the app.'
  }
  try {
    uIOhook.start()
    running = true
    return null
  } catch {
    return 'Global keys could not start on this system.'
  }
}

export function startHotkeys(onEvent: (event: HotkeyEvent) => void) {
  send = onEvent
  uIOhook.on('keydown', (e) => down('key', e.keycode, e))
  uIOhook.on('keyup', (e) => up('key', e.keycode, e))
  uIOhook.on('mousedown', (e) => down('mouse', Number(e.button), e))
  uIOhook.on('mouseup', (e) => up('mouse', Number(e.button), e))
  // The release of a held key is not seen on the lock screen or after sleep.
  powerMonitor.on('lock-screen', releaseAll)
  powerMonitor.on('suspend', releaseAll)
}

export function stopHotkeys() {
  if (running) uIOhook.stop()
  running = false
}

export function setHotkeys(next: Hotkeys): string | null {
  releaseAll()
  hotkeys = next
  return isWayland ? useSystemShortcuts() : listenIfNeeded()
}

export function captureHotkey(): Promise<Binding | null> {
  finishCapture(null)
  return new Promise((resolve) => {
    capture = resolve
    if (listenIfNeeded()) finishCapture(null)
  })
}
export const cancelCapture = () => finishCapture(null)

/** Press-only keys for Wayland: mute and deafen. */
function useSystemShortcuts(): string | null {
  globalShortcut.unregisterAll()
  for (const name of ['mute', 'deafen'] as const) {
    const b = hotkeys[name]
    if (!b || b.kind !== 'key') continue
    const key = [b.ctrl && 'Ctrl', b.alt && 'Alt', b.shift && 'Shift', b.meta && 'Super', KEY_NAMES.get(b.code)]
    try {
      if (!globalShortcut.register(key.filter(Boolean).join('+'), () => send({ name, down: true }))) throw new Error()
    } catch {
      return `Your desktop did not accept ${b.label} as a global key.`
    }
  }
  return null
}
