import { app, dialog } from 'electron'
import updater from 'electron-updater'
import type { UpdateState } from '../../shared/app'

const { autoUpdater } = updater
const CHECK_MS = 4 * 60 * 60 * 1000
const DOWNLOAD_PAGE = 'https://github.com/Skroople/tincan/releases/latest'

export function startUpdates(report: (state: UpdateState) => void) {
  if (!app.isPackaged) return
  // macOS installs updates only for apps signed with a paid Apple account.
  const canInstall = process.platform !== 'darwin'
  autoUpdater.autoDownload = canInstall
  autoUpdater.autoInstallOnAppQuit = canInstall
  autoUpdater.on('error', (error) => console.warn('update check failed:', error.message))
  autoUpdater.on('update-available', ({ version }) => {
    if (!canInstall) report({ state: 'download', version, url: DOWNLOAD_PAGE })
  })
  autoUpdater.on('update-downloaded', ({ version }) => report({ state: 'ready', version }))
  const check = () => void autoUpdater.checkForUpdates().catch(() => {})
  check()
  setInterval(check, CHECK_MS)
}

export function installUpdate(inCall: boolean) {
  if (inCall) return void dialog.showMessageBox({ message: 'End the call first, then restart to update.' })
  autoUpdater.quitAndInstall(true, true)
}
