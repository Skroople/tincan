// Runs real copies of Tincan against a local server and checks that groups work between them.
// Usage: npm run build, then node scripts/groups.mjs [chat] [file] [host] [voice] [basics] [video] [slow] [sizes] [switch] [quit] [six] [old] [voiced]. Without names it runs all parts.
// MINUTES=10 makes the part `six` end with a call of that length.
// OLD=<folder with a build of version 0.4.1> runs the part `old`, and OLD_VOICE=<folder with version 0.5.0> the part `voiced`.
// SERVER=<port> lets several runs go on at the same time. They use the ports from there on, so leave 100 between them.
// Set TINCAN_APP to test a packaged program. It must be built with enableNodeCliInspectArguments: true, unlike the released one.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { createSocket } from 'node:dgram'
import { createRequire } from 'node:module'
import { cpus, tmpdir } from 'node:os'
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

/** Made-up cameras and screens. Each person has a colour, and a screen is white on its right side. */
const COLOURS = [[200, 40, 40], [40, 170, 60], [50, 80, 220], [210, 180, 30], [170, 50, 190], [30, 180, 190]]
const SHARED_TONE = 3000
const PICTURES = (me) => `(() => {
  const COLOURS = ${JSON.stringify(COLOURS)}, NAMES = ${JSON.stringify(NAMES)}, me = ${me}
  const paint = (kind, width, height, fps) => {
    const canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d', { alpha: false })
    const track = new MediaStreamTrackGenerator({ kind: 'video' }), out = track.writable.getWriter(), start = performance.now()
    const noise = new OffscreenCanvas(256, 256), dots = noise.getContext('2d'), pixels = dots.createImageData(256, 256)
    for (let i = 0; i < pixels.data.length; i++) pixels.data[i] = i % 4 === 3 ? 255 : Math.random() * 256
    dots.putImageData(pixels, 0, 0)
    let n = 0
    const draw = () => {
      if (track.readyState === 'ended') return
      const now = performance.now()
      n = Math.max(n + 1, Math.floor((now - start) * fps / 1000))
      g.fillStyle = 'rgb(' + COLOURS[me] + ')'
      g.fillRect(0, 0, width, height)
      if (kind === 'screen') { g.fillStyle = '#fff'; g.fillRect(width / 2, 0, width / 2, height) }
      // The top stays plain, to recognise the picture. The rest moves, so that the encoder has work to do.
      for (let i = 0; i < 60; i++) {
        g.fillStyle = 'hsl(' + (i * 47 % 360) + ' 60% ' + (30 + i % 5 * 10) + '%)'
        g.fillRect((i * 211 + n * (3 + i % 7)) % width, height * (0.3 + (i * 0.137) % 0.6), width / 14, height / 12)
      }
      // Needs as many bits as it can get, like a game.
      if (kind === 'screen') for (let i = 0; i < 2; i++) g.drawImage(noise, (i * 311 + n * 37) % width, height * (0.3 + (i % 4) * 0.15), height / 4.5, height / 4.5)
      if (out.desiredSize > 0) out.write(new VideoFrame(canvas, { timestamp: Math.round((now - start) * 1000) })).catch(() => {})
      setTimeout(draw, Math.max(0, start + (n + 1) * 1000 / fps - performance.now()))
    }
    draw()
    return track
  }
  const media = navigator.mediaDevices, real = media.getUserMedia.bind(media)
  media.getUserMedia = async (c) => {
    if (!c.video) return real(c)
    const { mandatory } = c.video
    return new MediaStream([mandatory ? paint('screen', mandatory.maxWidth, mandatory.maxHeight, 60) : paint('camera', 1280, 720, 30)])
  }
  media.getDisplayMedia = async ({ video, audio }) => {
    const stream = new MediaStream([paint('screen', video.width.max, video.height.max, 30)])
    if (audio) {
      const context = new AudioContext(), tone = context.createOscillator(), to = context.createMediaStreamDestination()
      tone.frequency.value = ${SHARED_TONE}
      tone.connect(to)
      tone.start()
      stream.addTrack(to.stream.getAudioTracks()[0])
    }
    return stream
  }
  const frames = async (track, ms, each) => {
    const copy = track.clone(), reader = new MediaStreamTrackProcessor({ track: copy }).readable.getReader()
    const late = setTimeout(() => void reader.cancel(), ms)
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      const enough = each(value)
      value.close()
      if (enough) break
    }
    clearTimeout(late)
    copy.stop()
  }
  const shown = () => [...document.querySelectorAll('.tile')].filter((t) => t.querySelector('video')?.srcObject)
  /** Whose picture is in each tile, such as "Ada: Ada camera". */
  window.pictures = async () => (await Promise.all(shown().map(async (tile) => {
    const name = tile.querySelector('strong')?.textContent ?? tile.querySelector('.caption').textContent.split(' screen')[0] + ' screen'
    let what = 'nothing'
    await frames(tile.querySelector('video').srcObject.getVideoTracks()[0], 400, (frame) => {
      const g = new OffscreenCanvas(32, 18).getContext('2d')
      g.drawImage(frame, 0, 0, 32, 18)
      const at = (x) => [...g.getImageData(x, 2, 1, 1).data.slice(0, 3)], [left, right] = [at(4), at(28)]
      const far = COLOURS.map((c) => c.reduce((sum, v, i) => sum + Math.abs(v - left[i]), 0)), best = far.indexOf(Math.min(...far))
      what = (far[best] < 90 ? NAMES[best] : 'unknown ' + left) + (right.every((v) => v > 215) ? ' screen' : ' camera')
      return true
    })
    return name + ': ' + what
  }))).sort().join(', ')
  /** The size of most frames, frames per second and the longest wait for a frame (ms) of the large picture, or of this person's tile, as they arrive. */
  window.arrives = async (ms, name) => {
    const tile = shown().find((t) => (name ? t.querySelector('strong')?.textContent === name : t.classList.contains('stage')))
    if (!tile) return null
    let n = 0, still = 0, last = performance.now()
    const sizes = {}
    const note = () => { const now = performance.now(); still = Math.max(still, now - last); last = now }
    await frames(tile.querySelector('video').srcObject.getVideoTracks()[0], ms, (f) => { n++; sizes[f.displayHeight] = (sizes[f.displayHeight] ?? 0) + 1; note(); return false })
    note()
    return { height: Number(Object.keys(sizes).sort((a, b) => sizes[b] - sizes[a])[0]), fps: Math.round(n * 1000 / ms), still: Math.round(still) }
  }
  /** Sends this person's video through a program that carries only so much. */
  const Real = RTCPeerConnection
  window.RTCPeerConnection = class extends Real {
    get localDescription() {
      const d = super.localDescription
      return window.detour && d && /m=video/.test(d.sdp) ? { type: d.type, sdp: d.sdp.replace(/a=candidate.*\\r\\n/g, '') } : d
    }
    async setRemoteDescription(d) {
      if (!window.detour || !/m=video/.test(d.sdp)) return super.setRemoteDescription(d)
      window.detourTo = d.sdp.match(/a=candidate:\\S+ 1 udp \\d+ (\\d+\\.\\d+\\.\\d+\\.\\d+) (\\d+) typ host/).slice(1)
      while (!window.detourPort) await new Promise((r) => setTimeout(r, 10))
      let first = true
      const sdp = d.sdp.replace(/a=candidate.*\\r\\n/g, () => { const line = first ? 'a=candidate:1 1 udp 2130706431 ' + window.detourTo[0] + ' ' + window.detourPort + ' typ host\\r\\n' : ''; first = false; return line })
      return super.setRemoteDescription({ type: d.type, sdp })
    }
  }
})()`
/** Passes a person's video on, but no more than this much. What waits longer than 300 ms is lost, like in a slow router. */
async function slowRoad(person, mbps) {
  await person.until('window.detourTo')
  const [address, to] = await person.run('window.detourTo'), near = createSocket('udp4'), out = createSocket('udp4')
  await Promise.all([new Promise((r) => near.bind(0, '0.0.0.0', r)), new Promise((r) => out.bind(0, '0.0.0.0', r))])
  const road = { mbps, lost: 0, bytes: 0, close: () => { near.close(); out.close() } }
  let client, free = 0
  near.on('message', (data, from) => { client = from; out.send(data, Number(to), address) })
  out.on('message', (data) => {
    const now = performance.now()
    if (free - now > 300) return void road.lost++
    road.bytes += data.length
    free = Math.max(free, now) + data.length * 8 / (road.mbps * 1000)
    setTimeout(() => { try { near.send(data, client.port, client.address) } catch { /* closed */ } }, free - now)
  })
  await person.run(`window.detourPort = ${near.address().port}`)
  return road
}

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
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: LISTEN + ';' + PICTURES(NAMES.indexOf(this.name)) })
    // Noise suppression removes a steady tone.
    await this.until('!!window.tincan')
    await this.run(`tincan.loadSettings().then((s) => tincan.saveSettings({ ...s, noiseSuppression: false }))`)
    await this.send('Page.reload')
    await this.until(`!!window.hearing`)
    await this.fill('input[name=name]', this.name)
    await this.click('Continue')
    await this.sees('Start a group or join one')
  }
  async until(expression, ms = 15000, what = expression) {
    for (const end = Date.now() + ms; Date.now() < end; await wait(50)) {
      // A page that reloads meanwhile never answers.
      const value = await Promise.race([this.run(expression).catch(() => null), wait(8000)])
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
  /** Loads the window again, which is like starting Tincan again. */
  async reload() {
    await this.run('window.old = true')
    await this.main.run(`void process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.reload()`)
    await this.until('!window.old && !!window.tincan')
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
  async share(height, fps) {
    await this.click('Share screen')
    const pick = (text) => this.run(`[...document.querySelectorAll('dialog label')].find((l) => l.textContent.trim() === '${text}').querySelector('input').click()`)
    await this.until(`!!document.querySelector('.sources input:checked')`, 10000, 'a screen to share')
    await pick(`${height}p`)
    await pick(`${fps} fps`)
    await this.click('Share')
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

const SERVER = Number(process.env.SERVER ?? 8890)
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
let port = SERVER + 810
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
/** Waits until each of them sees exactly these cameras, and this person's screen. */
const shows = (all, cameras, screen, ms) => Promise.all(all.map(async (p) => {
  const wanted = [...cameras.map((o) => `${o.name}: ${o.name} camera`), ...(screen && screen !== p ? [`${screen.name}'s screen: ${screen.name} screen`] : [])].sort().join(', ')
  let seen
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if ((seen = await p.run('pictures()')) === wanted) return
  throw new Error(`${p.name} sees ${seen || 'nothing'} instead of ${wanted || 'nothing'}`)
}))
const ask = (script) => execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()
/** The id of a program that another one started, or 0. */
const child = (parent, name) => Number(windows
  ? ask(`(Get-CimInstance Win32_Process -Filter "ParentProcessId=${parent} and Name like '${name}%'").ProcessId`)
  : execFileSync('sh', ['-c', `pgrep -P ${parent} ${name} || true`], { encoding: 'utf8' }).trim())
const cpuSeconds = (pid) => Number(ask(`(Get-Process -Id ${pid}).TotalProcessorTime.TotalSeconds.ToString([cultureinfo]::InvariantCulture)`))
const picture = join(temp, 'picture.png')
const everyone = (all, text, ms) => Promise.all(all.map((p) => p.sees(text, ms)))

/** Presses a key like a person does. */
const press = async (p, key, keyCode, modifiers = 0) => {
  for (const type of ['keyDown', 'keyUp']) await p.send('Input.dispatchKeyEvent', { type, key, windowsVirtualKeyCode: keyCode, modifiers, ...(key === 'Enter' ? { text: '\r' } : {}) })
}
const typeIn = async (p, text) => {
  await p.run(`document.querySelector('.composer textarea').focus()`)
  await p.send('Input.insertText', { text })
}
/** The message with this text, and a button in it. */
const row = (text) => `[...document.querySelectorAll('.message')].find((m) => m.querySelector('.text')?.textContent.startsWith(${JSON.stringify(text)}))`
const inRow = async (p, text, label) => {
  const button = `[...${row(text)}?.querySelectorAll('button') ?? []].find((b) => b.ariaLabel === '${label}' || b.textContent === '${label}')`
  await p.until(`!!${button}`, 5000, `${label} on "${text}"`)
  await p.run(`${button}.click()`)
}
const onScreen = (text) => `(() => { const r = ${row(text)}?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight })()`
/** Replying, deleting, mentions, typing and search between two people, the same in a group and without one. */
async function basics(kind, a, b) {
  const it = (text, step) => timed(`${kind}: ${text}`, step)
  const first = 'The first message, about çiğ köfte'
  await it('typing shows until the message arrives', async () => {
    await typeIn(b, 'hel')
    await a.sees(`${b.name} is typing`, 1500)
    await b.say('hello')
    await a.sees('hello')
    await a.until(`!${inText('is typing')}`, 1000, 'the end of typing')
  })
  await it('search finds the first of 230 messages and goes there', async () => {
    await a.say(first)
    for (let i = 0; i < 229; i++) await a.say(`message ${i}`)
    await b.sees('message 228')
    await b.reload()
    await b.sees('message 228')
    await b.until(`!${row(first)}`, 2000, 'only the newest messages: ' + (await b.run(`document.querySelectorAll('.message').length`)))
    await press(b, 'f', 70, 2)
    await b.until(`document.activeElement?.type === 'search'`, 2000, 'the search field')
    await b.send('Input.insertText', { text: 'KOFTE cig' })
    await b.until(`document.querySelectorAll('.search li').length === 1`, 8000, 'one result')
    await b.run(`document.querySelector('.search li button').click()`)
    await b.until(onScreen(first), 8000, 'the message on the screen')
  })
  await it('a reply shows what it answers, and leads there', async () => {
    await inRow(b, first, 'Reply')
    await b.sees('Replying to')
    await typeIn(b, 'with lemon')
    await press(b, 'Enter', 13)
    await a.until(`${row('with lemon')}?.querySelector('.quote')?.textContent === ${JSON.stringify(a.name + first)}`, 3000, 'the quote')
    await a.run(`${row('with lemon')}.querySelector('.quote').click()`)
    await a.until(onScreen(first), 3000, 'the message on the screen')
  })
  await it('a name is offered after @, and stands out for that person', async () => {
    await typeIn(a, `hey @${b.name.slice(0, 2).toLowerCase()}`)
    await a.until(`document.querySelector('.names [aria-selected=true]')?.textContent === '${b.name}'`, 2000, 'the name')
    await press(a, 'Enter', 13)
    await typeIn(a, 'look')
    await press(a, 'Enter', 13)
    await b.until(`${row(`hey @${b.name} look`)}?.dataset.called === 'true'`, 3000, 'the mention')
    if (await a.run(`${row(`hey @${b.name} look`)}.dataset.called`) !== 'false') throw new Error('it stands out for the author too')
  })
  await it('a deleted message and a deleted picture disappear for good', async () => {
    await a.attach(picture)
    await b.until(`!!document.querySelector('.picture img')`, 8000, 'the picture')
    const withPicture = `[...document.querySelectorAll('.message')].find((m) => m.querySelector('.picture'))`
    await a.until(`!!${withPicture}`)
    await a.run(`[...${withPicture}.querySelectorAll('button')].find((b) => b.ariaLabel === 'Delete').click()`)
    await a.run(`[...${withPicture}.querySelectorAll('button')].find((b) => b.textContent === 'Delete').click()`)
    await inRow(a, first, 'Delete')
    await inRow(a, first, 'Delete')
    await b.until(`!${withPicture} && !${row(first)} && ${row('with lemon')}.querySelector('.quote').textContent === 'Deleted message'`, 3000, 'the deletion')
    await b.reload()
    await b.sees('with lemon')
    await b.until(`!${withPicture} && ${row('with lemon')}.querySelector('.quote').textContent === 'An earlier message'`, 3000, 'the same after a restart')
    await b.run(`${row('with lemon')}.querySelector('.quote').click()`)
    await b.until(`${row('with lemon')}.querySelector('.quote').textContent === 'Deleted message' && !${row(first)}`, 5000, 'the same after loading older messages')
  })
}

const parts = {
  async basics() {
    const [ada, can, deniz, ece, filiz] = await people(5)
    writeFileSync(picture, Buffer.from(PICTURE, 'base64'))
    const code = await ada.startGroup('Basics')
    for (const p of [can, deniz]) await p.join(code)
    for (const p of [ada, can]) await p.until(`document.querySelectorAll('.person').length === 3 && !${inText('Offline')}`, 15000, 'three people')
    await ece.click('More options')
    await ece.click('Start a two-person conversation')
    await ece.fill('input[name=server]', `http://127.0.0.1:${SERVER}`)
    await ece.fill('input[name=key]', 'test')
    await ece.click('Start')
    const invite = await ece.until(`document.querySelector('.step code')?.textContent`)
    await ece.click('Open the conversation')
    await filiz.click('I have a code')
    await filiz.enterCode(invite)
    for (const [p, other] of [[ece, 'Filiz'], [filiz, 'Ece']]) await p.until(`document.querySelector('.composer textarea')?.placeholder.includes('${other}')`)
    // Both must know that the other one is there.
    await wait(500)
    await Promise.all([basics('group', ada, can), basics('two people', ece, filiz)])
  },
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

  /** Six people with cameras, and one of them shares a screen. */
  async video() {
    const all = await people(6), [ada, can, deniz, ece, filiz, gul] = all
    const code = await ada.startGroup('Pictures')
    await Promise.all(all.slice(1).map((p) => p.join(code)))
    for (const p of all) await p.until(`document.querySelectorAll('.person').length === 6`, 30000, 'six people')
    await ada.click('Start call')
    for (const p of all.slice(1)) await p.click('Join call')
    await Promise.all(all.map((p) => p.hears(all.filter((o) => o !== p), 5000)))
    const before0 = await ada.run('everyone().length')
    check(before0 === 10, `no video connection before somebody uses it (${before0} connections)`)

    await timed('the first camera reaches everyone', async () => { await can.click('Turn camera on'); await shows(all, [can], null, 3000) })
    await timed('everyone sees every camera under the right name', async () => {
      for (const p of all) if (p !== can) await p.click('Turn camera on')
      await shows(all, all, null, 5000)
    })
    const camera = await deniz.run(`arrives(3000, 'Can')`)
    check(camera.height === 360 && camera.fps >= 25, `with six cameras each one is small: ${camera.height}p, ${camera.fps} fps`)
    await timed('a shared screen reaches everyone', async () => { await can.share(1080, 60); await shows(all, all, can, 3000) })
    await timed('its sound too', () => Promise.all(all.filter((p) => p !== can).map((p) =>
      p.until(`hearing(300, [${SHARED_TONE}]).then((h) => h === '${SHARED_TONE}')`, 4000, 'the shared sound'))))
    await ece.until(`[...document.querySelectorAll('button')].some((b) => b.disabled && b.ariaLabel === 'Can is sharing')`, 3000, 'who shares')
    await timed('everyone still hears everyone', () => Promise.all(all.map((p) => p.hears(all.filter((o) => o !== p), 3000))))
    await timed('the screen arrives large', () => deniz.until(`arrives(1000).then((s) => s.height === 1080 && s.fps >= 45)`, 15000, '1080p'))

    const pid = child(ada.app.pid, 'tincan-video'), voices = await Promise.all(all.map((p) => p.run('madeUp()')))
    const before = cpuSeconds(pid), at = Date.now()
    await wait(8000)
    const load = (cpuSeconds(pid) - before) / ((Date.now() - at) / 1000) / cpus().length * 100
    check(load < 5, `the video program uses ${load.toFixed(1)}% of the processor`)
    const lost = (await Promise.all(all.map((p) => p.run('madeUp()')))).map(([made, sum], i) => (made - voices[i][0]) / (sum - voices[i][1]) * 100)
    check(Math.max(...lost) < 1, `at most ${Math.max(...lost).toFixed(2)}% of a voice was lost`)

    await timed('cameras go off and on without mixing people up', async () => {
      for (let i = 0; i < 4; i++) for (const p of [deniz, ece]) { await p.click('Turn camera off'); await p.click('Turn camera on') }
      await deniz.click('Turn camera off')
      await shows(all, all.filter((p) => p !== deniz), can, 4000)
    })
    await timed('video comes back after its program was killed', async () => {
      process.kill(pid)
      await ece.until(`!document.querySelector('.stage')`, 25000, 'the end of the screen')
      await shows(all, all.filter((p) => p !== deniz), can, 20000)
    })
    await timed('the next person can share when the first one stops', async () => {
      await can.click('Stop sharing')
      await filiz.share(720, 30)
      await shows(all, all.filter((p) => p !== deniz), filiz, 5000)
    })
    await timed('the picture of someone who quits goes away', async () => {
      stop(filiz.app)
      const rest = all.filter((p) => p !== filiz)
      await shows(rest, rest.filter((p) => p !== deniz), null, 15000)
    })
    await ada.click('Leave')
    const rest = [can, deniz, ece, gul]
    await timed('the host leaves the call and video goes on', () => shows(rest, [can, ece, gul], null, 3000))
    for (const p of rest) await p.click('Leave')
    await timed('the video program ends with the call', async () => {
      for (let i = 0; child(ada.app.pid, 'tincan-video'); i++) { if (i > 10) throw new Error('still running'); await wait(200) }
    })
  },

  /** One viewer's internet is slow. */
  async slow() {
    const all = await people(4), [ada, can, deniz, ece] = all
    const code = await ada.startGroup('Slow')
    await Promise.all(all.slice(1).map((p) => p.join(code)))
    for (const p of all) await p.until(`document.querySelectorAll('.person').length === 4`, 30000, 'four people')
    await ada.click('Start call')
    for (const p of all.slice(1)) await p.click('Join call')
    await Promise.all(all.map((p) => p.hears(all.filter((o) => o !== p), 5000)))
    await deniz.run('window.detour = true')
    await can.share(1080, 60)
    const road = await slowRoad(deniz, 4)
    try {
      await shows([ada, ece, deniz], [], can, 8000)
      await ece.until(`arrives(1000).then((s) => s.height === 1080 && s.fps >= 45)`, 15000, '1080p')
      await deniz.until(`arrives(1000).then((s) => s?.height === 720)`, 30000, 'the small size')
      const { bytes, lost } = road
      const [slow, fast] = await Promise.all([deniz.run('arrives(20000)'), ece.run('arrives(20000)')])
      console.log(`     ${((road.bytes - bytes) / 2.5e6).toFixed(1)} Mbps reached the slow viewer, ${road.lost - lost} packets were lost on the way`)
      check(slow.height === 720 && slow.fps >= 20, `4 Mbps get the small size: ${slow.height}p, ${slow.fps} fps`)
      check(slow.still < 1500, `its picture never stands still for long: ${slow.still} ms at most`)
      check(fast.height === 1080 && fast.fps >= 50, `the others keep the large one: ${fast.height}p, ${fast.fps} fps`)
      check(await deniz.hears([ada, can, ece], 3000).then(() => true, () => false), 'the slow viewer hears everyone')
      road.mbps = 1
      await wait(12_000)
      check(await deniz.hears([ada, can, ece], 3000).then(() => true, () => false), 'with 1 Mbps the viewer still hears everyone')
      road.mbps = 100
      await timed('a faster connection brings the large size', () => deniz.until(`arrives(1000).then((s) => s?.height === 1080)`, 75000, '1080p'))
    } finally { road.close() }
  },

  /** Every quality, as it arrives at a guest. */
  async sizes() {
    const [ada, can] = await people(2)
    await can.join(await ada.startGroup('Sizes'))
    for (const p of [ada, can]) await p.until(`document.querySelectorAll('.person').length === 2`, 30000, 'two people')
    await ada.click('Start call')
    await can.click('Join call')
    await can.hears([ada], 5000)
    for (const height of [720, 1080, 1440, 2160]) for (const fps of [30, 60]) {
      await ada.share(height, fps)
      let got
      for (const end = Date.now() + 12000; Date.now() < end;) {
        got = await can.run('arrives(1500)')
        if (got?.height === height && got.fps >= fps * 0.9) break
      }
      check(got?.height === height && got.fps >= fps * 0.8, `${height}p at ${fps} fps arrives as ${got?.height}p at ${got?.fps} fps`)
      await ada.click('Stop sharing')
      await can.until(`!document.querySelector('.stage')`, 4000, 'the end of the screen')
    }
    await ada.menu('Group settings')
    await ada.run(`[...document.querySelectorAll('dialog label')].find((l) => l.textContent.trim() === '10').querySelector('input').click()`)
    await ada.run(`document.querySelector('dialog[open]').close()`)
    await ada.share(1080, 60)
    await timed('a limit of 10 Mbps brings the small size', () => can.until(`arrives(1000).then((s) => s?.height === 720)`, 10000, '720p'))
    await ada.menu('Group settings')
    await timed('and the host reads why', () => ada.sees('Your limit is lowering the picture quality.', 3000))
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
  /** 0.5.0 knows group calls without video. */
  async voiced() {
    if (!process.env.OLD_VOICE) return console.log('skipped, because OLD_VOICE is not set')
    const all = await people(3, [undefined, process.env.OLD_VOICE]), [ada, can, deniz] = all
    check(await can.main.run(`process.mainModule.require('electron').app.getVersion()`) === '0.5.0', 'Can has 0.5.0')
    const code = await ada.startGroup('Mixed video')
    await can.join(code)
    await deniz.join(code)
    await ada.click('Start call')
    for (const p of [can, deniz]) await p.click('Join call')
    const hearAll = () => Promise.all(all.map((p) => p.hears(all.filter((o) => o !== p), 5000)))
    await timed('everyone hears everyone with an old guest', hearAll)
    await ada.click('Turn camera on')
    await deniz.share(720, 30)
    await timed('the new ones see each other', () => Promise.all([shows([deniz], [ada], null, 5000), shows([ada], [ada], deniz, 5000)]))
    await timed('and everyone still hears everyone', hearAll)
    for (const p of [deniz, can, ada]) await p.click('Leave')
    await timed('a reply, a mention and a deletion do not disturb the old guest', async () => {
      await ada.say('a question')
      await deniz.sees('a question')
      await inRow(deniz, 'a question', 'Reply')
      await typeIn(deniz, 'an answer')
      await press(deniz, 'Enter', 13)
      await can.sees('an answer')
      await can.say('@Ada and thanks')
      await ada.until(`${row('@Ada and thanks')}?.dataset.called === 'true'`, 3000, 'the mention')
      await inRow(ada, 'a question', 'Delete')
      await inRow(ada, 'a question', 'Delete')
      await can.until(`!${inText('a question')}`, 3000, 'the deletion')
      await deniz.until(`${row('an answer')}.querySelector('.quote').textContent === 'Deleted message'`, 3000, 'the deletion')
    })

    await ada.menu('Group settings')
    await ada.click('Stop hosting')
    await can.click('Host on this PC')
    await deniz.sees('Start call', 15000)
    await ada.run(`document.querySelector('dialog[open]')?.close()`)
    await deniz.click('Start call')
    await ada.click('Join call')
    await timed('the new ones call each other with an old host', () => Promise.all([ada.hears([deniz], 5000), deniz.hears([ada], 5000)]))
    await timed('a message still gets through an old host', async () => { await typeIn(ada, 'through the old host'); await press(ada, 'Enter', 13); await deniz.sees('through the old host') })
    await timed('and see why there are no cameras', () => ada.until(`[...document.querySelectorAll('button')].some((b) => b.disabled && /after the host updates Tincan/.test(b.ariaLabel + b.title))`, 3000, 'the reason'))
  },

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
