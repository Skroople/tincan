// Runs real copies of Tincan against a local server and checks that groups work between them.
// Usage: npm run build, then node scripts/groups.mjs [chat] [file] [host] [voice] [switch] [quit] [six] [old]. Without names it runs all parts.
// MINUTES=10 makes the part `six` end with a call of that length.
// OLD=<folder with a build of version 0.4.1> runs the part `old`.
// Set TINCAN_APP to test a packaged program. It must be built with enableNodeCliInspectArguments: true, unlike the released one.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const NAMES = ['Ada', 'Can', 'Deniz', 'Ece', 'Filiz', 'Gül']
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const windows = process.platform === 'win32'
/** The folders of the test profiles, deleted at the end. */
const profiles = []
const temp = mkdtempSync(join(tmpdir(), 'tincan-groups-'))
const started = []
let failed = 0

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const json = (port) => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => [])
const inText = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

function check(good, text) {
  console.log(`${good ? 'ok  ' : 'FAIL'} ${text}`)
  if (!good) failed++
}
/** Runs a step and reports how long it took. */
async function timed(text, step) {
  const at = Date.now()
  try { await step(); check(true, `${text} (${((Date.now() - at) / 1000).toFixed(1)} s)`) }
  catch (error) { check(false, `${text}: ${error.message}`); throw error }
}
/** On Windows wrangler and Electron leave children behind unless the whole tree is stopped. */
function stop(child) {
  if (child.exitCode !== null) return
  if (windows) try { execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }) } catch { /* already gone */ }
  else child.kill()
}

/** Evaluates code in a page, or in the app's main process. */
async function connect(port) {
  let target
  for (let i = 0; i < 80 && !target; i++) {
    target = (await json(port)).find((t) => t.type === 'page' || t.type === 'node')
    if (!target) await wait(250)
  }
  if (!target) throw new Error(`nothing answers on port ${port}`)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
  const waiting = new Map()
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m); waiting.delete(m.id) }
  const gone = { result: { exceptionDetails: { text: 'the app is gone' } } }
  ws.onclose = () => { for (const done of waiting.values()) done(gone); waiting.clear() }
  let n = 0
  const send = (method, params = {}) => new Promise((done) => { if (ws.readyState !== 1) return done(gone); waiting.set(++n, done); ws.send(JSON.stringify({ id: n, method, params })) })
  return {
    send,
    async run(expression) {
      const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true, includeCommandLineAPI: true })
      if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
      return result?.result?.value
    }
  }
}

/** What each person says: their own tone, a quarter of a second on and off. */
const toneOf = (name) => 600 + 200 * NAMES.indexOf(name)
function toneFile(name) {
  const rate = 48000, sound = Buffer.alloc(44 + rate * 4)
  sound.write('RIFF'); sound.writeUInt32LE(36 + rate * 4, 4); sound.write('WAVEfmt ', 8); sound.writeUInt32LE(16, 16)
  sound.writeUInt16LE(1, 20); sound.writeUInt16LE(1, 22); sound.writeUInt32LE(rate, 24); sound.writeUInt32LE(rate * 2, 28)
  sound.writeUInt16LE(2, 32); sound.writeUInt16LE(16, 34); sound.write('data', 36); sound.writeUInt32LE(rate * 4, 40)
  for (let i = 0; i < rate * 2; i++) {
    const on = i % (rate / 2) < rate / 4
    sound.writeInt16LE(on ? Math.round(9000 * Math.sin((2 * Math.PI * toneOf(name) * i) / rate)) : 0, 44 + i * 2)
  }
  const path = join(temp, `${toneOf(name)}.wav`)
  writeFileSync(path, sound)
  return path
}
/** Runs in each page before Tincan: keeps its connections, to listen to what really arrives on them. */
const LISTEN = `(() => {
  const Real = RTCPeerConnection, all = new Set()
  window.RTCPeerConnection = class extends Real { constructor(...a) { super(...a); all.add(this) } }
  // A hidden window draws no frames.
  window.requestAnimationFrame = (run) => setTimeout(() => run(performance.now()), 16)
  window.cancelAnimationFrame = clearTimeout
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices), opened = []
  navigator.mediaDevices.getUserMedia = async (c) => { const s = await real(c); opened.push(...s.getAudioTracks()); return s }
  window.microphones = () => opened.filter((t) => t.readyState === 'live').length
  let context
  const ears = new Map()
  window.everyone = () => [...all]
  window.arriving = () => [...all].filter((pc) => pc.connectionState === 'connected').flatMap((pc) => pc.getReceivers()).filter((r) => r.track.kind === 'audio')
  window.hearing = async (ms, tones) => {
    context ??= new AudioContext()
    for (const { track } of arriving()) if (!ears.has(track)) {
      const ear = context.createAnalyser()
      ear.fftSize = 4096
      context.createMediaStreamSource(new MediaStream([track])).connect(ear)
      ears.set(track, ear)
    }
    const heard = new Set(), bins = new Float32Array(2048)
    for (const end = performance.now() + ms; performance.now() < end; await new Promise((r) => setTimeout(r, 40))) {
      for (const { track } of arriving()) {
        ears.get(track)?.getFloatFrequencyData(bins)
        for (const tone of tones) if (ears.has(track) && bins[Math.round(tone * 4096 / context.sampleRate)] > -60) heard.add(tone)
      }
    }
    return [...heard].sort((a, b) => a - b).join()
  }
  /** For each tone: when it was last heard, and the longest silence, in ms. */
  window.watch = async (ms, tones) => {
    await hearing(0, tones)
    const start = Date.now(), last = tones.map(() => start), gap = tones.map(() => 0), bins = new Float32Array(2048)
    const note = (n, now) => { gap[n] = Math.max(gap[n], now - last[n]); last[n] = now }
    while (Date.now() < start + ms) {
      for (const { track } of arriving()) {
        ears.get(track)?.getFloatFrequencyData(bins)
        tones.forEach((tone, n) => { if (ears.has(track) && bins[Math.round(tone * 4096 / context.sampleRate)] > -60) note(n, Date.now()) })
      }
      await new Promise((r) => setTimeout(r, 15))
    }
    return { last, gap: gap.map((g, n) => Math.max(g, Date.now() - last[n])) }
  }
  /** How much of the received voice was made up because packets came late or not at all. */
  window.madeUp = async () => {
    let made = 0, all = 0
    for (const { track } of arriving()) for (const pc of everyone()) if (pc.getReceivers().some((r) => r.track === track)) {
      for (const s of (await pc.getStats(track)).values()) if (s.type === 'inbound-rtp') { made += s.concealedSamples - s.silentConcealedSamples; all += s.totalSamplesReceived }
    }
    return [made, all]
  }
})()`

class Person {
  constructor(name, port, folder = '.') { Object.assign(this, { name, port, folder, profile: `groups${process.pid}x${port}` }) }

  async open() {
    const program = process.env.TINCAN_APP
    this.app = spawn(program ?? createRequire(import.meta.url)('electron'), [
      ...(program ? [] : [this.folder]), `--remote-debugging-port=${this.port}`, `--inspect=${this.port + 50}`,
      '--hidden', '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${toneFile(this.name)}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])
    ], { env: { ...process.env, TINCAN_PROFILE: this.profile }, stdio: 'ignore' })
    started.push(this.app)
    Object.assign(this, await connect(this.port))
    this.main = await connect(this.port + 50)
    profiles.push(await this.main.run(`process.mainModule.require('electron').app.getPath('userData')`))
    await this.send('Page.enable')
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: LISTEN })
    // Noise suppression removes a steady tone.
    await this.run(`tincan.loadSettings().then((s) => tincan.saveSettings({ ...s, noiseSuppression: false }))`)
    await this.send('Page.reload')
    await this.until(`!!window.hearing`)
    await this.fill('input[name=name]', this.name)
    await this.click('Continue')
    await this.sees('Start a group or join one')
  }
  async until(expression, ms = 15000, what = expression) {
    for (const end = Date.now() + ms; Date.now() < end; await wait(50)) {
      const value = await this.run(expression).catch(() => null)
      if (value) return value
    }
    const text = await this.run('document.body.innerText').catch(() => 'the app is gone')
    throw new Error(`${this.name} did not get ${what}. On the screen: ${String(text).replace(/\s+/g, ' ').slice(0, 300)}`)
  }
  sees(text, ms) { return this.until(inText(text), ms, `"${text}"`) }
  async click(label) {
    const text = JSON.stringify(label)
    const button = `[...document.querySelectorAll('button')].find((b) => !b.disabled && (b.textContent.trim() === ${text} || b.ariaLabel === ${text}))`
    await this.until(`!!${button}`, 15000, `the button ${label}`)
    await this.run(`${button}.click()`)
  }
  async fill(field, value) {
    await this.until(`!!document.querySelector('${field}')`, 15000, field)
    await this.run(`(() => {
      const e = document.querySelector('${field}')
      e.focus()
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, ${JSON.stringify(value)})
      e.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
  }
  async say(text) { await this.fill('.composer textarea', text); await this.click('Send') }
  async menu(item) { await this.until(`!!document.querySelector('.chat-name')`); await this.run(`document.querySelector('.chat-name').click()`); await this.click(item) }
  async attach(path) {
    const { result } = await this.send('Runtime.evaluate', { expression: `document.querySelector('input[type=file]')` })
    await this.send('DOM.setFileInputFiles', { objectId: result.result.objectId, files: [path] })
  }
  /** Chooses `path` in the next save dialog. */
  async saveTo(path) {
    await this.main.run(`process.mainModule.require('electron').dialog.showSaveDialog = async () => ({ filePath: ${JSON.stringify(path)} })`)
  }
  /** Quits like the menu does. */
  async quit() {
    void this.main.run(`process.mainModule.require('electron').app.quit()`)
  }
  async startGroup(title) {
    await this.click('More options')
    await this.click('Group with another meeting point')
    await this.fill('input[name=title]', title)
    await this.fill('input[name=server]', `http://127.0.0.1:${SERVER}`)
    await this.click('Start')
    const code = await this.until(`document.querySelector('.step code')?.textContent`, 15000, 'the group code')
    await this.click('Open the group')
    await this.sees('You are hosting')
    return code
  }
  async enterCode(code) {
    await this.fill('textarea[name=code]', code)
    await this.click('Join')
  }
  async join(code) {
    await this.click('I have a code')
    await this.enterCode(code)
    await this.sees('Join this group?')
    await this.click('Join')
  }
  /** Waits until exactly these people are heard. */
  async hears(others, ms = 2000) {
    const wanted = others.map((p) => toneOf(p.name)).sort((a, b) => a - b).join(), tones = NAMES.map(toneOf)
    let heard
    for (const end = Date.now() + ms; ;) {
      heard = await this.run(`hearing(700, ${JSON.stringify(tones)})`)
      if (heard === wanted) return
      if (Date.now() > end) throw new Error(`${this.name} hears ${heard || 'nothing'} instead of ${wanted || 'nothing'}`)
    }
  }
  /** Cuts this app off from the network, or connects it again. All its connections live in one process. */
  async network(on) {
    pause(await this.main.run(`process.mainModule.require('electron').app.getAppMetrics().find((p) => p.serviceName === 'network.mojom.NetworkService').pid`), !on)
  }
  /** All of the app's processes, in MB. */
  memory() {
    return this.main.run(`process.mainModule.require('electron').app.getAppMetrics().reduce((sum, p) => sum + p.memory.workingSetSize / 1024, 0)`)
  }
}

const SERVER = 8890
async function server() {
  const child = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '-c', 'server/wrangler.jsonc', '--port', String(SERVER),
    '--persist-to', mkdtempSync(join(temp, 'server-')), '--var', 'SETUP_KEY:test'], { stdio: 'ignore' })
  started.push(child)
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${SERVER}`).then(() => true, () => false)) return child
    await wait(300)
  }
  throw new Error('the local server did not start')
}
let port = 9700
async function people(count, folders = []) {
  const all = NAMES.slice(0, count).map((name, i) => new Person(name, port++, folders[i]))
  await Promise.all(all.map((p) => p.open()))
  return all
}
/** Pauses or continues a process. */
function pause(pid, on) {
  if (!windows) return process.kill(pid, on ? 'SIGSTOP' : 'SIGCONT')
  const script = `$t = Add-Type -PassThru -Name P -Namespace T -MemberDefinition '
    [DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h);
    [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);'
    exit $t::${on ? 'NtSuspendProcess' : 'NtResumeProcess'}((Get-Process -Id ${pid}).Handle)`
  execFileSync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'ignore' })
}
const everyone = (all, text, ms) => Promise.all(all.map((p) => p.sees(text, ms)))

const parts = {
  async chat() {
    const all = await people(6)
    const [ada, can, deniz] = all
    let code, old
    await timed('a two-person conversation starts first', async () => {
      await can.click('More options')
      await can.click('Start a two-person conversation')
      await can.fill('input[name=server]', `http://127.0.0.1:${SERVER}`)
      await can.fill('input[name=key]', 'test')
      await can.click('Start')
      const invite = await can.until(`document.querySelector('.step code')?.textContent`)
      await can.click('Open the conversation')
      await deniz.click('I have a code')
      await deniz.enterCode(invite)
      await deniz.until(`document.querySelector('.composer textarea')?.placeholder.includes('Can')`)
      await can.click('Call')
      await deniz.click('Answer')
      await can.sees('Leave')
    })
    await timed('one starts a group and five join', async () => {
      old = code = await ada.startGroup('Six')
      for (const p of all.slice(1)) {
        if (p === can || p === deniz) { await p.menu('I have a code'); await p.enterCode(code); await p.sees('Join this group?'); await p.click('Join') }
        else await p.join(code)
      }
      for (const p of all) await p.until(`document.querySelectorAll('.person').length === 6 && !${inText('Offline')}`, 30000, 'six people online')
    })
    await timed('messages from all six reach all six', async () => {
      for (const p of all) await p.say(`hello from ${p.name}`)
      for (const p of all) await everyone(all, `hello from ${p.name}`)
    })
    await timed('an edit reaches all six', async () => {
      await ada.click('Edit')
      await ada.fill('.edit textarea', 'an edited message')
      await ada.click('Save')
      await everyone(all, 'an edited message')
    })
    await timed('a reaction reaches all six', async () => {
      await can.run(`document.querySelector('[aria-label="React"]').click()`)
      await can.until(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '👍'); b?.click(); return !!b })()`)
      await everyone(all, '👍')
    })
    await timed('a picture reaches all six', async () => {
      await ada.run(`(() => {
        const data = new DataTransfer()
        data.items.add(new File([Uint8Array.from(atob('${PICTURE}'), (c) => c.charCodeAt(0))], 'dot.png', { type: 'image/png' }))
        const input = document.querySelector('input[type=file]')
        input.files = data.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
      await Promise.all(all.map((p) => p.until(`[...document.querySelectorAll('.chat img')].some((i) => i.naturalWidth === 1)`, 15000, 'the picture')))
    })
    await timed('the two-person call went on, and its chat still sends', async () => {
      await can.sees('In a call with Deniz')
      const writesTo = (p, name) => p.until(`document.querySelector('.composer textarea')?.placeholder.includes('${name}')`, 5000, `the chat with ${name}`)
      await can.click('Show')
      await writesTo(can, 'Deniz')
      await can.say('only for two')
      await deniz.click('Show')
      await writesTo(deniz, 'Can')
      await deniz.sees('only for two')
      if (await ada.run(inText('only for two'))) throw new Error('a private message reached the group')
    })
    await timed('a removed person sees it and cannot come back with the old code', async () => {
      const gone = all[5]
      await ada.menu('Group settings')
      await ada.click(`Remove ${gone.name}`)
      await ada.run(`document.querySelector('.members .leave').click()`)
      await gone.sees('You were removed from this group')
      await gone.click('Leave group')
      await gone.sees('Start a group or join one')
      await gone.join(old)
      await gone.sees('This code no longer works', 30000)
      await ada.until(`document.querySelectorAll('.members li').length === 5`)
    })
  },

  async file() {
    const [ada, can, deniz] = await people(3)
    const code = await ada.startGroup('Files')
    await can.join(code)
    await deniz.join(code)
    for (const p of [ada, can, deniz]) await p.until(`document.querySelectorAll('.person').length === 3`, 20000, 'three people')
    const from = join(temp, 'large.bin'), to = join(temp, 'received.bin')
    const out = openSync(from, 'w')
    for (let i = 0; i < 300; i++) writeSync(out, randomBytes(1024 * 1024))
    closeSync(out)
    await deniz.saveTo(to)
    const before = await ada.memory()
    let most = before
    await timed('300 MB go from one guest to the other through the host', async () => {
      await can.attach(from)
      await deniz.sees('large.bin')
      await deniz.click('Save')
      for (const end = Date.now() + 90000; !existsSync(to); await wait(300)) {
        if (Date.now() > end) throw new Error('it did not arrive in 90 seconds')
        most = Math.max(most, await ada.memory())
      }
    })
    check(sha(from) === sha(to), 'the received file is identical')
    // A hidden window frees memory later than a visible one, where it was 150 MB.
    check(most - before < 350, `the host needed ${Math.round(most - before)} MB more memory (${Math.round(before)} before)`)
  },

  async host(local) {
    const all = await people(6)
    const [ada, can, ...rest] = all
    const code = await ada.startGroup('Hosts')
    for (const p of all.slice(1)) await p.join(code)
    for (const p of all) await p.until(`document.querySelectorAll('.person').length === 6`, 30000, 'six people')
    await ada.say('written before the host left')
    await everyone(all, 'written before the host left')
    await ada.quit()
    await timed('everybody sees that the host left', () => everyone(all.slice(1), 'Nobody is hosting'))
    await rest[0].say('written while nobody hosted')
    await timed('another person hosts, and the four others are back', async () => {
      await can.click('Host on this PC')
      await Promise.all(rest.map((p) => p.until(`[...document.querySelectorAll('.person')].some((t) => t.innerText.includes('Can') && t.innerText.includes('Host'))`, 15000, 'the new host')))
      await everyone(all.slice(1), 'written while nobody hosted')
    })
    stop(local)
    await wait(3000)
    await timed('the chat goes on without the server', async () => {
      await rest[1].say('written without a server')
      await everyone(all.slice(1), 'written without a server')
    })
  },

  async voice() {
    const all = await people(3)
    const [ada, can, deniz] = all
    const code = await ada.startGroup('Voices')
    for (const p of all.slice(1)) await p.join(code)
    for (const p of all) await p.until(`document.querySelectorAll('.person').length === 3`, 30000, 'three people')
    await ada.click('Start call')
    await ada.until(`!!document.querySelector('button.leave')`, 5000, 'the call')
    for (const p of [can, deniz]) await timed(`${p.name} joins and hears the others`, async () => {
      await p.click('Join call')
      await p.hears(p === can ? [ada] : [ada, can], 3000)
    })
    for (const p of all) await timed(`${p.name} hears exactly the others`, () => p.hears(all.filter((o) => o !== p)))

    const tile = (p) => `[...document.querySelectorAll('.person')].find((t) => t.querySelector('strong').textContent === '${p.name}')`
    const outline = (p) => `Number(${tile(p)}.style.getPropertyValue('--level')) > 0.2`
    await timed('everyone sees an outline around each person who talks', () =>
      Promise.all(all.flatMap((p) => all.map((o) => p.until(outline(o), 4000, `an outline around ${o.name}`)))))
    await can.click('Mute')
    await timed('a muted person is silent and shown as muted', () => Promise.all([
      deniz.hears([ada]), deniz.until(`!!${tile(can)}.querySelector('[aria-label=Muted]')`, 2000, 'the sign'), deniz.until(`!(${outline(can)})`, 4000, 'no outline')
    ]))
    const press = (p, name, down) => p.main.run(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('hotkey', { name: '${name}', down: ${down} })`)
    await timed('the mute key works while another window is open', async () => { await press(can, 'mute', true); await deniz.hears([ada, can]) })
    await timed('deafen works by key', async () => {
      await press(can, 'deafen', true)
      await ada.until(`!!${tile(can)}.querySelector('[aria-label=Deafened]')`, 2000, 'the sign')
      await press(can, 'deafen', true)
      await ada.hears([can, deniz])
    })
    await ada.click('Leave')
    await timed('the host leaves and the others go on', () => Promise.all([can.hears([deniz]), deniz.hears([can]), ada.sees('Can and Deniz are in a call')]))
    await ada.click('Join call')
    await timed('the host is back in the call', () => Promise.all([ada.hears([can, deniz], 4000), can.hears([ada, deniz], 4000)]))
  },

  /** Can has a two-person chat with Deniz and a group with Ada, and is only ever in one call. */
  async switch() {
    const [ada, can, deniz] = await people(3)
    await can.click('More options')
    await can.click('Start a two-person conversation')
    await can.fill('input[name=server]', `http://127.0.0.1:${SERVER}`)
    await can.fill('input[name=key]', 'test')
    await can.click('Start')
    const two = await can.until(`document.querySelector('code')?.textContent`, 15000, 'the invite code')
    await can.click('Open the conversation')
    await deniz.click('I have a code')
    await deniz.enterCode(two)
    await can.sees('Online')
    await can.join(await ada.startGroup('Friday crew'))
    await ada.until(`document.querySelectorAll('.person').length === 2`, 15000, 'two people')
    await ada.click('Start call')
    await can.sees('Ada is in a call')

    await can.click('Deniz')
    await can.click('Call')
    await deniz.click('Answer')
    await timed('a two-person call works beside a group', () => Promise.all([can.hears([deniz], 8000), deniz.hears([can], 8000)]))
    await can.click('Friday crew')
    await can.sees('In a call with Deniz')
    await can.click('Join call')
    await timed('joining the group call ends the two-person call', () =>
      Promise.all([can.hears([ada], 5000), ada.hears([can], 5000), deniz.hears([], 5000), deniz.until(`!document.querySelector('button.leave')`, 5000, 'the end of the call')]))
    check(await can.run('microphones()') === 1 && await deniz.run('microphones()') === 0, 'only the microphones of people in a call are open')

    await can.click('Deniz')
    await timed('the group call shows while another chat is open', () => can.sees('In a call in Friday crew'))
    await deniz.click('Call')
    await can.click('Answer')
    await timed('answering a call leaves the group call', () =>
      Promise.all([can.hears([deniz], 8000), deniz.hears([can], 8000), ada.hears([], 8000), ada.until(`!${inText('In call')} && ${inText('Not in call')}`, 5000, 'that Can left')]))
    check(await can.run('microphones()') === 1, 'one microphone is open')
  },

  /** What the host's PC does while it carries a call. */
  async quit() {
    const [ada, can, deniz] = await people(3)
    const code = await ada.startGroup('Friday crew')
    await can.join(code)
    await deniz.join(code)
    await ada.until(`document.querySelectorAll('.person').length === 3`, 15000, 'three people')
    const awake = `Array.from({ length: 30 }, (_, id) => id).some((id) => process.mainModule.require('electron').powerSaveBlocker.isStarted(id))`
    check(!(await ada.main.run(awake)), 'the PC may sleep without a call')
    await can.click('Start call')
    await deniz.click('Join call')
    await ada.sees('Can and Deniz are in a call')
    check(await ada.main.run(awake), 'the host stays awake, also outside the call')
    check(await can.main.run(awake), 'a guest in the call stays awake')

    const answer = (button) => ada.main.run(`(() => {
      const { dialog } = process.mainModule.require('electron')
      globalThis.asked = []
      dialog.showMessageBox = async (...a) => { const o = a.at(-1); asked.push(o.message); return { response: (o.buttons ?? []).indexOf('${button}') } }
    })()`)
    await answer('Stay')
    await ada.quit()
    await wait(1500)
    check(await ada.main.run('asked.join()').catch(() => 'gone') === 'Quit and end the call for 2 people?', 'quitting asks first')
    await timed('the call goes on after Stay', () => Promise.all([can.hears([deniz]), deniz.hears([can])]))
    await ada.run('tincan.installUpdate()')
    await wait(500)
    check((await ada.main.run('asked.at(-1)')).startsWith('End the call first'), 'no update restarts the app during the call')

    await ada.menu('Group settings')
    await ada.click('Stop hosting')
    await timed('stopping to host asks too', () => ada.sees('This ends the call for 2 people.'))
    await ada.click('Cancel')
    await can.click('Leave')
    await ada.sees('Deniz is in a call')
    await answer('Quit')
    await ada.quit()
    await timed('after Quit, the last person sees why the call ended', () => deniz.sees('Ada stopped hosting, so the call ended.', 4000))
    check(!(await deniz.main.run(awake)), 'the PC may sleep again')
  },

  async six() {
    const all = await people(6), [ada, can, deniz, ece, ...rest] = all
    const code = await ada.startGroup('Six')
    await Promise.all(all.slice(1).map((p) => p.join(code)))
    for (const p of all) await p.until(`document.querySelectorAll('.person').length === 6`, 30000, 'six people')
    const inside = `!!document.querySelector('button.leave + .note')?.textContent.includes(':')`
    await ada.click('Start call')
    await ada.until(inside, 5000, 'the call')
    for (const p of all.slice(1)) await timed(`${p.name} joins`, async () => { await p.click('Join call'); await p.until(inside, 2000, 'the call') })
    await timed('everyone hears exactly the other five', () => Promise.all(all.map((p) => p.hears(all.filter((o) => o !== p), 3000))))

    const cpu = `process.mainModule.require('electron').app.getAppMetrics().reduce((sum, p) => sum + p.cpu.cumulativeCPUUsage, 0)`
    const cores = await ada.main.run(`process.mainModule.require('os').cpus().length`)
    const used = await ada.main.run(cpu), at = Date.now()
    await wait(8000)
    const load = ((await ada.main.run(cpu)) - used) / ((Date.now() - at) / 1000) / cores * 100
    check(load <= 5, `the host's app uses ${load.toFixed(1)}% of the processor`)

    let watching = deniz.run(`watch(2500, [${toneOf('Can')}])`)
    await wait(1000)
    const muted = Date.now()
    await can.click('Mute')
    const late = (await watching).last[0] - muted
    check(late < 500, `a muted person is silent after ${Math.max(0, late)} ms`)
    await can.click('Unmute')

    watching = deniz.run(`watch(4000, [${toneOf('Can')}, ${toneOf('Ece')}])`)
    await wait(1000)
    await ada.click('Leave')
    const gaps = (await watching).gap.map((g) => g - 250)
    check(Math.max(...gaps) < 500, `the others lose ${Math.max(0, ...gaps)} ms when the host leaves the call`)
    await ada.click('Join call')

    const big = join(temp, 'big.bin'), copy = join(temp, 'copy.bin')
    const out = openSync(big, 'w')
    for (let i = 0; i < 300; i++) writeSync(out, randomBytes(1024 * 1024))
    closeSync(out)
    const before = await deniz.run('madeUp()')
    await can.attach(big)
    await deniz.sees('big.bin', 30000)
    await deniz.saveTo(copy)
    await timed('a 300 MB file arrives during the call', async () => {
      await deniz.click('Save')
      for (const end = Date.now() + 60000; !existsSync(copy); await wait(200)) if (Date.now() > end) throw new Error('it did not arrive')
    })
    const after = await deniz.run('madeUp()'), part = (after[0] - before[0]) / (after[1] - before[1]) * 100
    check(part < 1, `${part.toFixed(2)}% of the voice was made up meanwhile`)

    const back = () => Promise.all([ece.hears(all.filter((p) => p !== ece), 15000), can.hears(all.filter((p) => p !== can), 15000)])
    await ece.network(false)
    await ece.hears([], 5000)
    await wait(5000)
    await ece.network(true)
    await timed('a person is back after 8 s without a connection', back)
    await ece.network(false)
    await ece.sees('Reconnecting', 20000)
    await ece.network(true)
    await timed('a person is back after a longer break', back)

    const minutes = Number(process.env.MINUTES ?? 0)
    if (minutes) {
      const memory = await ada.memory()
      await wait(minutes * 60_000)
      const grown = (await ada.memory()) - memory
      check(grown < 50, `after ${minutes} minutes the host uses ${Math.round(grown)} MB more`)
      await timed('everyone still hears everyone', () => Promise.all(all.map((p) => p.hears(all.filter((o) => o !== p), 3000))))
    }

    await ada.main.run(`process.mainModule.require('electron').dialog.showMessageBox = async () => ({ response: 1 })`)
    await ada.quit()
    await timed('everyone sees that the host ended the call', () => everyone(all.slice(1), 'Ada stopped hosting, so the call ended.', 2000))
    await can.click('Host on this PC')
    await Promise.all([deniz, ...rest].map((p) => p.until(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'Start call' && !b.disabled)`, 15000, 'Start call')))
    await deniz.click('Start call')
    await can.click('Join call')
    await rest[0].click('Join call')
    await timed('a call works with the new host', () => Promise.all([can.hears([deniz, rest[0]], 5000), deniz.hears([can, rest[0]], 5000), rest[0].hears([can, deniz], 5000)]))
  },

  /** Ada hosts with 0.4.1, then Can hosts with this version. */
  async old() {
    if (!process.env.OLD) return console.log('skipped, because OLD is not set')
    const [ada, can, deniz] = await people(3, [process.env.OLD])
    check(await ada.main.run(`process.mainModule.require('electron').app.getVersion()`) === '0.4.1', 'Ada has 0.4.1')
    const code = await ada.startGroup('Mixed')
    await can.join(code)
    await deniz.join(code)
    await timed('guests see why they cannot call', () => everyone([can, deniz], 'Calls work after the host updates Tincan.', 6000))
    check(!(await can.run(inText('Start call'))), 'there is no button that cannot work')
    await ada.say('hello from the old one')
    await everyone([can, deniz], 'hello from the old one')
    await can.say('hello from the new one')
    await timed('chat works with the old host', () => everyone([ada, deniz], 'hello from the new one'))

    await ada.menu('Group settings')
    await ada.click('Stop hosting')
    await can.click('Host on this PC')
    await deniz.sees('Start call', 15000)
    await can.click('Start call')
    await deniz.click('Join call')
    await timed('the new ones call each other', () => Promise.all([can.hears([deniz], 5000), deniz.hears([can], 5000)]))
    await ada.run(`document.querySelector('dialog[open]')?.close()`)
    await can.say('and the old one still chats')
    await timed('chat works with the old guest', () => everyone([ada, deniz], 'and the old one still chats', 15000))
  }
}

const wanted = process.argv.slice(2)
try {
  for (const name of wanted.length ? wanted : Object.keys(parts)) {
    console.log(`\n${name}`)
    const first = started.length
    await parts[name](await server()).catch((error) => { if (!failed) check(false, error.message) })
    for (const child of started.splice(first)) stop(child)
    await wait(1000)
  }
} finally {
  for (const child of started) stop(child)
  await wait(1000)
  for (const folder of profiles) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
process.exit(failed ? 1 : 0)
