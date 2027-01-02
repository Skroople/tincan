import { contextBridge, ipcRenderer } from 'electron'
import { GROUP_CALLS, type GroupStorage } from '../../shared/group'
import type {
  Account, Binding, HotkeyEvent, Hotkeys, PlatformInfo, ScreenSource, Settings, UpdateState, VideoCarrier
} from '../../shared/app'

const call = <T>(channel: string) => (...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args)
const listen = <T>(channel: string) => (handler: (value: T) => void) => {
  const listener = (_: unknown, value: T) => handler(value)
  ipcRenderer.on(channel, listener)
  return () => { ipcRenderer.off(channel, listener) }
}

const bridge = {
  platform: call<PlatformInfo>('platform'),
  loadSettings: call<Settings>('settings:load'),
  saveSettings: call<void>('settings:save') as (settings: Settings) => Promise<void>,
  loadAccount: call<Account | null>('account:load'),
  saveAccount: call<void>('account:save') as (account: Account | null) => Promise<void>,
  autostart: call<boolean>('autostart') as (on?: boolean) => Promise<boolean>,

  screenSources: call<ScreenSource[]>('screen:sources'),
  chooseScreen: call<void>('screen:choose') as (id: string, sound: boolean) => Promise<void>,

  setHotkeys: call<string | null>('hotkeys:set') as (hotkeys: Hotkeys) => Promise<string | null>,
  captureHotkey: call<Binding | null>('hotkeys:capture'),
  cancelCapture: call<void>('hotkeys:cancel'),
  onHotkey: listen<HotkeyEvent>('hotkey'),

  startSaving: call<string | null>('save:start') as (name: string) => Promise<string | null>,
  write: call<void>('save:write') as (id: string, data: ArrayBuffer) => Promise<void>,
  finishSaving: call<void>('save:finish') as (id: string) => Promise<void>,
  cancelSaving: call<void>('save:cancel') as (id: string) => Promise<void>,

  showWindow: call<void>('window:show'),
  askAttention: call<void>('window:attention'),
  inCall: call<void>('in-call') as (active: boolean) => Promise<void>,
  /** How many others are in a call that goes through this PC. */
  carrying: call<void>('carrying') as (count: number) => Promise<void>,

  groups: Object.fromEntries(GROUP_CALLS.map((name) => [name, call(`groups:${name}`)])) as unknown as GroupStorage,

  video: {
    join: call<string>('video:join'), lines: call<void>('video:lines'), screen: call<void>('video:screen'), leave: call<void>('video:leave'),
    close: call<void>('video:close'), limit: call<void>('video:limit'), onLimited: listen<{ room: string; limited: boolean }>('video:limited')
  } as VideoCarrier,

  onUpdate: listen<UpdateState>('update'),
  installUpdate: call<void>('update:install')
}
export type Bridge = typeof bridge

contextBridge.exposeInMainWorld('tincan', bridge)
