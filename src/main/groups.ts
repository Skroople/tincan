import { app, safeStorage } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { GROUP_CALLS } from '../../shared/group'
import { GroupStore } from './group-store'
import { write } from './store'

let store: Promise<GroupStore> | null = null

async function openStore() {
  const dir = app.getPath('userData')
  const path = join(dir, 'groups.key')
  let key: Buffer | null = null
  if (existsSync(path)) {
    try {
      key = Buffer.from((await safeStorage.decryptStringAsync(readFileSync(path))).result, 'base64')
    } catch (error) {
      // Without the system's secure storage nothing can be saved either, so the old key must stay where it is.
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw error
      renameSync(path, `${path}.${Date.now()}.old`)
    }
  }
  if (!key) {
    key = randomBytes(32)
    write('groups.key', await safeStorage.encryptStringAsync(key.toString('base64')))
  }
  return new GroupStore(dir, key)
}

export function handleGroups(handle: (channel: string, run: (...args: any[]) => unknown) => void) {
  for (const name of GROUP_CALLS) {
    handle(`groups:${name}`, async (...args) => {
      store ??= openStore()
      store.catch(() => { store = null })
      const opened = await store
      return (opened[name] as (...args: unknown[]) => unknown).apply(opened, args)
    })
  }
}
export const closeGroups = () => void store?.then((s) => s.close(), () => {})
