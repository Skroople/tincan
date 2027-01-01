// Finds the longest pause between pings that keeps a connection open.
// node helper/probe/keepalive/run.mjs <wss address> [minutes]
const [address, minutes = '30'] = process.argv.slice(2)
const pauses = [60, 120, 300, 600, 900, 0] // seconds, 0 sends nothing
const began = Date.now()
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const age = () => `${((Date.now() - began) / 60000).toFixed(1)} min`

const answered = (socket) => new Promise((done) => {
  const timer = setTimeout(() => done(false), 10_000)
  socket.addEventListener('message', () => { clearTimeout(timer); done(true) }, { once: true })
  socket.send('ping')
})

const lines = await Promise.all(pauses.map(async (pause) => {
  const name = pause ? `ping every ${pause} s` : 'no pings'
  const socket = new WebSocket(address)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error(`${name}: cannot connect`)) })
  let closed = ''
  socket.onclose = (event) => { closed = `closed after ${age()} (${event.code})` }
  let silent = ''
  const end = began + Number(minutes) * 60_000
  for (let next = pause ? Date.now() + pause * 1000 : Infinity; !closed && Date.now() < end; await sleep(500)) {
    if (Date.now() < next) continue
    next += pause * 1000
    if (!(await answered(socket)) && !closed) { silent = `no answer after ${age()}`; break }
  }
  const result = closed || silent || (await answered(socket) ? `still open after ${age()}` : closed || 'looked open, but no answer at the end')
  socket.close()
  return `${name}: ${result}`
}))
console.log(lines.join('\n'))
