import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'

// Each test file gets its own temp folder, so a folder one of its tests forgets to remove fails that file.
const shared = tmpdir()
const own = mkdtempSync(join(shared, 'file-'))
process.env.TMPDIR = own

afterAll(() => {
  const left = readdirSync(own)
  process.env.TMPDIR = shared
  rmSync(own, { recursive: true, force: true })
  if (left.length > 0) throw new Error(`This test file left ${left.length} folder(s) in the temp folder, such as ${left.slice(0, 3).join(', ')}. Make each with tempDir or sharedTempDir from scripts/temp-dir.ts.`)
})
