import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Points the run's temp folder at one folder of its own and removes it at the end, even after a test file that crashed. */
export default function setup() {
  const shared = tmpdir()
  const root = mkdtempSync(join(shared, 'highwing-test-'))
  process.env.TMPDIR = root
  return () => {
    process.env.TMPDIR = shared
    rmSync(root, { recursive: true, force: true })
  }
}
