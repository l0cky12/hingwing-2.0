import { statSync } from 'node:fs'
import { expect } from 'vitest'

/** Windows keeps no mode bits, and `stat` there says 0o666 of every file. A file in the user's profile is the user's by its folder's access list. */
const HAS_MODES = process.platform !== 'win32'

/** Expects the file or folder at `path` to have the POSIX mode `mode` and no bit more. */
export function expectMode(path: string, mode: number) {
  if (HAS_MODES) expect(statSync(path).mode & 0o777).toBe(mode)
}
