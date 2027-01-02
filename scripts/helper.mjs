// Builds the program that passes on video in groups, into helper/bin/<system>-<processor>.
// Usage: node scripts/helper.mjs [--all]. With --all also for the other processor that this system's installers serve.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const [os, goos, processors] = {
  win32: ['win', 'windows', ['x64']], darwin: ['mac', 'darwin', ['x64', 'arm64']], linux: ['linux', 'linux', ['x64']]
}[process.platform]
const wanted = process.argv.includes('--all') ? processors : [process.arch]
for (const arch of wanted) {
  const program = join('bin', `${os}-${arch}`, `tincan-video${os === 'win' ? '.exe' : ''}`)
  // On Windows a program with a console would open a black window.
  const flags = `-s -w${os === 'win' ? ' -H windowsgui' : ''}`
  execFileSync('go', ['build', '-trimpath', '-ldflags', flags, '-o', program, './cmd/video'], {
    cwd: join(import.meta.dirname, '../helper'), stdio: 'inherit',
    env: { ...process.env, GOOS: goos, GOARCH: arch === 'x64' ? 'amd64' : arch, CGO_ENABLED: '0' }
  })
  console.log(`helper/${program.replaceAll('\\', '/')}`)
}
