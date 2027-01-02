import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, SCREEN_HEIGHTS, type Account, type Settings } from '../../shared/app'

const file = (name: string) => join(app.getPath('userData'), name)

/** Writes beside the old file first, so a crash cannot leave half a file. */
export function write(name: string, data: string | Buffer) {
  writeFileSync(file(`${name}.new`), data, { mode: 0o600 })
  renameSync(file(`${name}.new`), file(name))
}

export function loadSettings(): Settings {
  try {
    const settings: Settings = { ...DEFAULT_SETTINGS, ...JSON.parse(readFileSync(file('settings.json'), 'utf8')) }
    // 0.5.0 also offered 480p.
    if (!SCREEN_HEIGHTS.includes(settings.screen.height)) settings.screen = { ...settings.screen, height: 720 }
    return settings
  } catch {
    return DEFAULT_SETTINGS
  }
}
export const saveSettings = (settings: Settings) => write('settings.json', JSON.stringify(settings, null, 2))

export async function loadAccount(): Promise<Account | null> {
  if (!existsSync(file('account.bin'))) return null
  try {
    return JSON.parse((await safeStorage.decryptStringAsync(readFileSync(file('account.bin')))).result)
  } catch {
    return null // Made by another system user or computer. The invite code opens the conversation again.
  }
}
export async function saveAccount(account: Account | null) {
  if (account) write('account.bin', await safeStorage.encryptStringAsync(JSON.stringify(account)))
  else rmSync(file('account.bin'), { force: true })
}
