import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'

const folder = mkdtempSync(join(tmpdir(), 'tincan-settings-'))
vi.mock('electron', () => ({ app: { getPath: () => folder }, safeStorage: {} }))
afterAll(() => rmSync(folder, { recursive: true }))

test('480p, which 0.5.0 offered, becomes 720p, and everything else stays', async () => {
  const { loadSettings } = await import('../src/main/store')
  const saved = (height: number) => {
    writeFileSync(join(folder, 'settings.json'), JSON.stringify({ volume: 0.4, screen: { height, fps: 30, sound: false } }))
    return loadSettings()
  }
  expect(saved(480)).toMatchObject({ volume: 0.4, screen: { height: 720, fps: 30, sound: false } })
  expect(saved(2160).screen.height).toBe(2160)
})
