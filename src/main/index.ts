import {
  BrowserWindow, Menu, Tray, app, desktopCapturer, dialog, ipcMain, nativeImage, nativeTheme, net, powerMonitor, powerSaveBlocker, protocol, safeStorage,
  session, shell, systemPreferences,
  type IpcMainInvokeEvent
} from 'electron'
import { createWriteStream, existsSync, mkdirSync, rmSync, writeFileSync, type WriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PlatformInfo, ScreenSource, UpdateState, Settings } from '../../shared/app'
import { closeGroups, handleGroups } from './groups'
import { cancelCapture, captureHotkey, isWayland, setHotkeys, startHotkeys, stopHotkeys } from './hotkeys'
import { loadAccount, loadSettings, saveAccount, saveSettings } from './store'
import { installUpdate, startUpdates } from './updates'
import { VideoHelper, startVideoProgram } from './video'

// A second profile on the same computer, used to test both sides of a conversation.
const profile = process.env.TINCAN_PROFILE
if (profile) app.setPath('userData', `${app.getPath('userData')}-${profile.replace(/\W/g, '')}`)

const DEV_URL = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const HOME = DEV_URL ?? 'app://tincan/index.html'
const RENDERER = join(__dirname, '../renderer')
const icon = nativeImage.createFromPath(join(__dirname, '../../build/icon.png'))

let window: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let inCall = false
/** How many other people are in a call that goes through this PC. */
let carrying = 0
let awake: number | null = null
let shuttingDown = false
let screenChoice: { id: string; sound: boolean } | null = null
let lastSources: Electron.DesktopCapturerSource[] = []
const video = new VideoHelper(startVideoProgram, (e) => window?.webContents.send('video:limited', e))

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])
// Electron points the Start menu shortcut of this ID at the running program. Test runs need their own ID, or the installed
// app gets the wrong icon, and an update reopens the test program instead.
app.setAppUserModelId(app.isPackaged && !profile ? 'com.skroople.tincan' : 'com.skroople.tincan.dev')
// Ring and voice must play without a click first.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', showWindow)
  app.on('activate', showWindow)
  app.on('before-quit', (e) => {
    quitting = !carrying || shuttingDown
    if (quitting) return
    e.preventDefault()
    void askToQuit()
  })
  app.on('will-quit', () => { stopHotkeys(); closeGroups(); video.stop() })
  app.on('window-all-closed', () => { if (quitting) app.quit() })
  nativeTheme.themeSource = 'dark'
  void app.whenReady().then(start)
  // macOS and Linux ask programs to quit when the computer shuts down. That must not wait for an answer.
  void app.whenReady().then(() => powerMonitor.on('shutdown', () => { shuttingDown = true }))
}

function start() {
  protocol.handle('app', (request) => {
    const path = normalize(join(RENDERER, decodeURIComponent(new URL(request.url).pathname)))
    if (!path.startsWith(RENDERER + sep)) return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(path).toString())
  })
  // The system key behind saved sign-ins reaches the disk about 10 seconds after first use. Starting now
  // means it is there by the time someone has joined.
  void safeStorage.encryptStringAsync('').catch(() => {})
  limitPermissions()
  answerScreenRequests()
  handleCalls()
  createWindow()
  createTray()
  startHotkeys((event) => window?.webContents.send('hotkey', event))
  startUpdates((state: UpdateState) => window?.webContents.send('update', state))
}

const isOurs = (url: string) => url.startsWith(DEV_URL ?? 'app://tincan/')

function limitPermissions() {
  const allowed = new Set(['media', 'display-capture', 'notifications', 'speaker-selection', 'fullscreen', 'clipboard-sanitized-write'])
  session.defaultSession.setPermissionRequestHandler(async (contents, permission, answer, details) => {
    const ok = allowed.has(permission) && isOurs(contents.getURL())
    if (ok && process.platform === 'darwin' && 'mediaTypes' in details) {
      for (const type of details.mediaTypes ?? []) {
        if (!(await systemPreferences.askForMediaAccess(type === 'audio' ? 'microphone' : 'camera'))) return answer(false)
      }
    }
    answer(ok)
  })
  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) =>
    allowed.has(permission) && isOurs(`${origin.replace(/\/$/, '')}/`))
}

function createWindow() {
  window = new BrowserWindow({
    width: 980, height: 720, minWidth: 420, minHeight: 480, show: false, icon,
    backgroundColor: '#000000', autoHideMenuBar: true, title: 'Tincan',
    // The page draws the bar itself, see #root::before in style.css. Windows adds only the three buttons, in the app's colours.
    ...(process.platform === 'win32' && {
      titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#000000', symbolColor: '#b0b0b0', height: 34 }
    }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: true, nodeIntegration: false,
      // Voice and key handling must keep working while another app is in front.
      backgroundThrottling: false
    }
  })
  const startHidden = process.argv.includes('--hidden')
  window.once('ready-to-show', () => { if (!startHidden) window?.show() })
  window.on('close', (e) => {
    e.preventDefault()
    window?.hide()
    if (!quitting) return
    // The window says goodbye to the other computers first. Without it they notice after about 10 seconds.
    void window?.webContents.executeJavaScript("window.dispatchEvent(new Event('pagehide'))").catch(() => {})
    setTimeout(() => window?.destroy(), 300)
  })
  window.on('focus', () => window?.flashFrame(false))
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (e) => e.preventDefault())
  void window.loadURL(HOME)
}

/** The PC does not go to sleep during a call, also when only others talk through it. The screen may still turn off. */
function stayAwake() {
  const needed = inCall || carrying > 0
  if (needed) awake ??= powerSaveBlocker.start('prevent-app-suspension')
  else if (awake !== null) { powerSaveBlocker.stop(awake); awake = null }
}

let asking = false
async function askToQuit() {
  if (asking) return
  asking = true
  const { response } = await dialog.showMessageBox({
    type: 'question', message: `Quit and end the call for ${carrying === 1 ? '1 person' : `${carrying} people`}?`,
    detail: 'The call goes through this computer.', buttons: ['Stay', 'Quit'], defaultId: 0, cancelId: 0
  })
  asking = false
  if (response !== 1) return
  carrying = 0
  app.quit()
}

function showWindow() {
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function createTray() {
  tray = new Tray(icon.resize({ width: process.platform === 'darwin' ? 18 : 24 }))
  tray.setToolTip('Tincan')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Tincan', click: showWindow },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]))
  tray.on('click', showWindow)
}

// ---- screen sharing ----

function answerScreenRequests() {
  session.defaultSession.setDisplayMediaRequestHandler((_request, answer) => {
    const choice = screenChoice
    screenChoice = null
    const video = lastSources.find((s) => s.id === choice?.id)
    if (!video) return answer({})
    answer(choice?.sound ? { video, audio: 'loopback' } : { video })
  })
}

async function screenSources(): Promise<ScreenSource[]> {
  lastSources = await desktopCapturer.getSources({
    types: ['screen', 'window'], thumbnailSize: { width: 400, height: 225 }, fetchWindowIcons: true
  })
  const own = window?.getMediaSourceId()
  const screensFirst = lastSources.toSorted((a, b) => Number(b.id.startsWith('screen')) - Number(a.id.startsWith('screen')))
  return screensFirst.filter((s) => s.id !== own).map((s) => ({
    id: s.id, name: s.name, kind: s.id.startsWith('screen') ? 'screen' : 'window',
    thumbnail: s.thumbnail.toDataURL(), icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null
  }))
}

// ---- starting with the system ----

const desktopEntry = join(homedir(), '.config/autostart/tincan.desktop')

function autostart(on?: boolean) {
  if (process.platform === 'linux') {
    const program = process.env.APPIMAGE ?? process.execPath
    if (on === true) {
      mkdirSync(join(desktopEntry, '..'), { recursive: true })
      writeFileSync(desktopEntry, `[Desktop Entry]\nType=Application\nName=Tincan\nExec="${program}" --hidden\n`)
    } else if (on === false) rmSync(desktopEntry, { force: true })
    return existsSync(desktopEntry)
  }
  const options = { args: ['--hidden'] }
  if (on !== undefined) app.setLoginItemSettings({ openAtLogin: on, ...options })
  return app.getLoginItemSettings(options).openAtLogin
}

// ---- writing received files ----

const saving = new Map<string, { path: string; stream: WriteStream; error: Error | null }>()

async function startSaving(name: string) {
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(-180) || 'file'
  const options = { defaultPath: join(app.getPath('downloads'), clean) }
  const { filePath } = await (window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options))
  if (!filePath) return null
  const id = crypto.randomUUID()
  const entry = { path: filePath, stream: createWriteStream(`${filePath}.part`), error: null as Error | null }
  entry.stream.on('error', (error) => { entry.error = error })
  saving.set(id, entry)
  return id
}

const entryFor = (id: string) => {
  const entry = saving.get(id)
  if (!entry) throw new Error('No such file transfer')
  return entry
}

async function write(id: string, data: ArrayBuffer) {
  const { stream } = entryFor(id)
  await new Promise<void>((ok, no) => stream.write(Buffer.from(data), (error) => (error ? no(error) : ok())))
}

async function finishSaving(id: string) {
  const entry = entryFor(id)
  await new Promise<void>((ok) => entry.stream.end(ok))
  if (entry.error) throw entry.error
  await rename(`${entry.path}.part`, entry.path)
  saving.delete(id)
}

async function cancelSaving(id: string) {
  const entry = saving.get(id)
  if (!entry) return
  saving.delete(id)
  await new Promise<void>((ok) => entry.stream.close(() => ok()))
  await rm(`${entry.path}.part`, { force: true })
}

// ---- calls from the window ----

function handleCalls() {
  const handle = (channel: string, run: (...args: any[]) => unknown) =>
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args) => {
      if (!isOurs(event.senderFrame?.url ?? '')) throw new Error('Not allowed')
      return run(...args)
    })

  handle('platform', (): PlatformInfo => ({
    os: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux',
    version: app.getVersion(), holdToTalk: !isWayland, screenSound: process.platform !== 'linux'
  }))
  handle('settings:load', () => {
    const settings = loadSettings()
    video.limit(settings.videoLimit)
    return settings
  })
  handle('settings:save', (settings: Settings) => { video.limit(settings.videoLimit); saveSettings(settings) })
  handle('account:load', loadAccount)
  handle('account:save', saveAccount)
  handle('autostart', autostart)
  handle('screen:sources', screenSources)
  handle('screen:choose', (id: string, sound: boolean) => { screenChoice = { id, sound } })
  handle('hotkeys:set', setHotkeys)
  handle('hotkeys:capture', captureHotkey)
  handle('hotkeys:cancel', cancelCapture)
  handle('save:start', startSaving)
  handle('save:write', write)
  handle('save:finish', finishSaving)
  handle('save:cancel', cancelSaving)
  handle('window:show', showWindow)
  handle('window:attention', () => { if (!window?.isFocused()) window?.flashFrame(true) })
  handle('in-call', (active: boolean) => { inCall = active; stayAwake() })
  handle('carrying', (count: number) => { carrying = count; stayAwake() })
  handle('video:join', (room: string, id: string, sdp: string, local: boolean) => video.join(room, id, sdp, local))
  handle('video:lines', (room: string, id: string, lines: (string | null)[]) => video.lines(room, id, lines))
  handle('video:screen', (room: string, id: string | null) => video.screen(room, id))
  handle('video:leave', (room: string, id: string) => video.leave(room, id))
  handle('video:close', (room: string) => video.close(room))
  handle('update:install', () => {
    if (!inCall && !carrying) quitting = true
    installUpdate(inCall || carrying > 0)
  })
  handleGroups(handle)
}
