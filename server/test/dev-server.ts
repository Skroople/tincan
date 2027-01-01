import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Runs the real server on this computer, with empty storage of its own. */
export async function startServer(port: number, vars: Record<string, string>) {
  const wrangler = spawn(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'dev', '-c', 'server/wrangler.jsonc', '--port', String(port),
    '--persist-to', mkdtempSync(join(tmpdir(), 'tincan-')), ...Object.entries(vars).flatMap(([name, value]) => ['--var', `${name}:${value}`])
  ], { stdio: ['pipe', 'pipe', 'pipe'] })
  for (let i = 0; i < 120; i++) {
    if (await fetch(`http://127.0.0.1:${port}`).then(() => true, () => false)) return { stop: () => { wrangler.kill() } }
    await new Promise((r) => setTimeout(r, 500))
  }
  wrangler.kill()
  throw new Error('server did not start')
}
