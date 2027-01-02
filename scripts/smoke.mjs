// Starts a packaged app and checks that its first screen appears, and that the program for group video runs. Usage: node scripts/smoke.mjs <program>
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'

const PORT = 9555
const app = spawn(process.argv[2], [`--remote-debugging-port=${PORT}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
  env: { ...process.env, TINCAN_PROFILE: 'smoke' }, stdio: 'inherit'
})
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let text = ''
for (let i = 0; i < 60 && !text.includes('What should they call you?'); i++) {
  await wait(500)
  const pages = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => [])
  const page = pages.find((p) => p.type === 'page')
  if (!page) continue
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  text = await new Promise((done) => {
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'document.body.innerText' } }))
    ws.onmessage = (e) => done(JSON.parse(e.data).result?.result?.value ?? '')
    ws.onerror = () => done('')
  })
  ws.close()
}
app.kill()

const resources = join(dirname(process.argv[2]), process.platform === 'darwin' ? '../Resources' : 'resources')
const helper = spawn(join(resources, 'helper', `tincan-video${process.platform === 'win32' ? '.exe' : ''}`))
const answered = await new Promise((done) => {
  helper.on('error', (error) => { console.log(error.message); done(false) })
  helper.stdout.on('data', (data) => done(JSON.parse(data).error !== undefined))
  helper.stdin.write('{"n":1,"do":"join","room":"smoke","id":"a","sdp":"nothing"}\n')
  setTimeout(() => done(false), 10_000).unref()
})
helper.stdin.end()
console.log(answered ? 'The video program answers.' : 'The video program does not answer.')
console.log(text ? `First screen:\n${text}` : 'The app did not show its first screen.')
// With process.exit, Node 24 crashes on Windows while the closed connections are being cleaned up.
process.exitCode = text.includes('What should they call you?') && answered ? 0 : 1
