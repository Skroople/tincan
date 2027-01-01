// Measures real encoding and drawing in the browser that Tincan ships with.
// npx electron helper/probe/encode.cjs <simulcast|tracks|single|scene> [seconds] [codec]
// All but `scene` need `probe relay` running.
const { app, BrowserWindow } = require('electron')

const [mode = 'simulcast', seconds = '12', codec = 'H265,H264,VP9'] = process.argv.slice(2)
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
// The browser names its encoder only to a page that uses a microphone, as Tincan does in a call.
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
if (mode === 'scene') {
  app.commandLine.appendSwitch('disable-frame-rate-limit')
  app.commandLine.appendSwitch('disable-gpu-vsync')
}
app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 640, height: 400, show: false, webPreferences: { backgroundThrottling: false } })
  window.webContents.on('console-message', (event) => {
    if (event.message === 'finished') app.quit()
    else if (!event.message.includes('Electron Security Warning')) console.log(event.message)
  })
  window.loadFile(`${__dirname}/encode.html`, { query: { mode, seconds, codec } })
  window.once('ready-to-show', () => window.showInactive())
})
