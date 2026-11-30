import type { Item, Session } from '@highwing/hermes/domain'
import { appendFile, stat } from 'node:fs/promises'
import { posix, win32, type PlatformPath } from 'node:path'
import type { FileAction, FileOutcome } from '../ipc-contract'

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i

/** A path from a Windows drive, such as `C:\notes.md`, which reads as a URL of the scheme `c:`. No URL scheme is one letter. */
export const isDrivePath = (text: string): boolean => /^[a-z]:[\\/]/i.test(text)

/** Whether a whole path is a POSIX one, which starts at `/`. Any other is Windows's, from a drive or a share. */
export const isPosixPath = (path: string): boolean => path.startsWith('/')

/** A Windows path that names its drive or share. `\reports\a.html` is absolute to Windows too, but on whatever drive is current. */
const isWholeWindowsPath = (path: string): boolean => /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(path)

export function* itemsOf(session: Session): Iterable<Item> {
  for (const turn of session.history) yield* turn.items
  if (session.run.state === 'running') yield* session.run.turn.items
}

// Windows takes either slash, so a file URL's path can name a step's file in the other spelling. POSIX matches as written.
const sameFile = (rules: PlatformPath, a: string, b: string) => a === b || (rules === win32 && win32.normalize(a) === win32.normalize(b))

const stepNamed = (session: Session, path: string, rules: PlatformPath) => {
  for (const item of itemsOf(session)) {
    if (item.kind === 'tool' && item.status.s === 'done' && item.status.diffs.some(diff => sameFile(rules, diff.path, path))) return true
  }
  return false
}

/**
 * The path rules of the machine a session's files are on, which may be Windows when this computer is not, and the
 * other way round. Its working folder says which. With none, a path says it of itself.
 */
const rulesOf = (session: Session, path: string): PlatformPath => (isPosixPath(session.cwd ?? path) ? posix : win32)

/** The whole path on the Hermes machine of a file a finished step named, as that machine writes it. null: no step named it, or nothing says where it is. */
export function openablePath(session: Session, path: string): string | null {
  if (URL_SCHEME.test(path) && !isDrivePath(path)) return null
  const rules = rulesOf(session, path)
  if (!stepNamed(session, path, rules)) return null
  const whole = rules === win32 ? isWholeWindowsPath : posix.isAbsolute
  if (whole(path)) return rules.normalize(path)
  // Two slashes start a share, so one that names no share is no file, not a folder of the working folder's drive.
  if (rules === win32 && /^[\\/]{2}/.test(path)) return null
  // A relative path, or a Windows one from the root of a drive it does not name, is in the working folder or on its drive.
  return session.cwd !== null && whole(session.cwd) ? rules.resolve(session.cwd, path) : null
}

export interface Opener {
  open(path: string): Promise<FileOutcome>
  show(path: string): Promise<FileOutcome>
  /** A link, in the user's browser or mail app. */
  browse(url: string): Promise<void>
}

const MISSING = new Set(['ENOENT', 'ENOTDIR'])

export function desktopOpener(shell: Pick<Electron.Shell, 'openPath' | 'showItemInFolder' | 'openExternal'>): Opener {
  const present = async (path: string): Promise<FileOutcome> => {
    try {
      await stat(path)
      return { ok: true }
    } catch (error) {
      return { ok: false, reason: MISSING.has((error as NodeJS.ErrnoException).code ?? '') ? 'missing' : 'failed' }
    }
  }
  return {
    async open(path) {
      const found = await present(path)
      if (!found.ok) return found
      return (await shell.openPath(path)) === '' ? { ok: true } : { ok: false, reason: 'failed' }
    },
    async show(path) {
      const found = await present(path)
      if (found.ok) shell.showItemInFolder(path)
      return found
    },
    browse: url => shell.openExternal(url).catch(() => {})
  }
}

export function recordingOpener(logFile: string): Opener {
  const record = (action: Exclude<FileAction, 'preview'>) => async (path: string): Promise<FileOutcome> => {
    await appendFile(logFile, `${JSON.stringify({ action, path })}\n`)
    return { ok: true }
  }
  return { open: record('open'), show: record('show'), browse: url => appendFile(logFile, `${JSON.stringify({ action: 'browse', url })}\n`) }
}
