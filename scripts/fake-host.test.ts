import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { tempDir } from './temp-dir'

const REPO = fileURLToPath(new URL('..', import.meta.url))

/** Starts the script as verify does and resolves once it has printed its bin folder. Its temp folder also holds tsx's cache. */
async function started() {
  const tmp = tempDir('fake-host-')
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/fake-host.ts', 'ok', 'fixtures/errand.jsonl'], {
    cwd: REPO, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, TMPDIR: tmp }
  })
  let text = ''
  for await (const chunk of child.stdout) {
    text += chunk
    if (text.includes('\n')) break
  }
  return { child, tmp, bin: (JSON.parse(text) as { bin: string }).bin }
}

/** Each test starts the script in a new node, which a busy machine is slow to start. */
// Windows ends a process without telling it, so the script has no signal to clean up after there.
describe.skipIf(process.platform === 'win32')('fake-host', { timeout: 30_000 }, () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('removes its bin folder and exits 0 on %s', async signal => {
    const { child, tmp, bin } = await started()
    expect(bin.startsWith(`${tmp}/`) && existsSync(bin)).toBe(true)
    child.kill(signal)
    const [code] = await once(child, 'exit')
    expect(code).toBe(0)
    expect(existsSync(bin)).toBe(false)
  })
})
