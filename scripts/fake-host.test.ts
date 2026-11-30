import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, parse } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { tempDir } from './temp-dir'

const REPO = fileURLToPath(new URL('..', import.meta.url))

/** Starts the script as verify does and resolves once it has printed its bin folder. Its temp folder also holds tsx's cache. Windows names that folder TEMP. */
async function started() {
  const tmp = tempDir('fake-host-')
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/fake-host.ts', 'ok', 'fixtures/errand.jsonl'], {
    cwd: REPO, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }
  })
  let text = ''
  for await (const chunk of child.stdout) {
    text += chunk
    if (text.includes('\n')) break
  }
  return { child, tmp, bin: (JSON.parse(text) as { bin: string }).bin }
}

/** Each test starts the script in a new node, which a busy machine is slow to start. */
describe('fake-host', { timeout: 30_000 }, () => {
  it('names a bin folder in its temp folder, which holds the three tools', async () => {
    const { child, tmp, bin } = await started()
    expect(dirname(bin)).toBe(tmp)
    expect([...new Set(readdirSync(bin).map(file => parse(file).name))].sort()).toEqual(['hermes', 'ssh', 'tailscale'])
    child.kill()
    await once(child, 'exit')
  })

  // Windows ends a process without telling it, so the script hears no signal there.
  describe.skipIf(process.platform === 'win32')('told to stop', () => {
    it.each(['SIGTERM', 'SIGINT'] as const)('removes its bin folder and exits 0 on %s', async signal => {
      const { child, bin } = await started()
      child.kill(signal)
      const [code] = await once(child, 'exit')
      expect(code).toBe(0)
      expect(existsSync(bin)).toBe(false)
    })
  })
})
