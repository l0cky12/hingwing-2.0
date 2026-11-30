import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, onTestFinished } from 'vitest'

// Windows lets go of a file a moment after the program that ran or held it ends.
const remove = (dir: string) => () => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })

/** A new empty folder that is removed when the running test finishes. Call it inside a test. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(remove(dir))
  return dir
}

/** A new empty folder for the tests of a describe block, removed after the last of them. Call it in the block's body. */
export function sharedTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  afterAll(remove(dir))
  return dir
}
