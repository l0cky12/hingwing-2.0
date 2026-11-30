import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { clashes } from './file-names'

const REPO = fileURLToPath(new URL('..', import.meta.url))

describe('clashes', () => {
  it('finds a module beside one whose name differs only in case, whatever their extensions', () => {
    expect(clashes(['chat/Sides.tsx', 'chat/sides.ts', 'chat/Thread.tsx'])).toEqual([['chat/Sides.tsx', 'chat/sides.ts']])
  })

  it('finds two modules one import names', () => {
    expect(clashes(['main/tray.ts', 'main/tray.tsx'])).toEqual([['main/tray.ts', 'main/tray.tsx']])
  })

  it('finds files and folders whose names differ only in case', () => {
    expect(clashes(['docs/README.md', 'docs/readme.md'])).toEqual([['docs/README.md', 'docs/readme.md']])
    expect(clashes(['src/Chat/a.ts', 'src/chat/b.ts'])).toEqual([['src/Chat/', 'src/chat/']])
  })

  it('passes a module beside a file of another kind, and the same name in two folders', () => {
    expect(clashes(['main/tray-icon.ts', 'main/tray-icon.png', 'chat/menu.ts', 'bots/menu.ts', 'computer/novnc.d.ts'])).toEqual([])
  })

  it('passes a JavaScript module beside the declaration file that types it', () => {
    expect(clashes(['scripts/version.mjs', 'scripts/version.d.mts'])).toEqual([])
  })
})

describe('the tracked files', () => {
  it('have names that a disk which ignores case keeps apart', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: REPO, encoding: 'utf8' }).split('\0').filter(Boolean)
    expect(clashes(tracked)).toEqual([])
  })
})
