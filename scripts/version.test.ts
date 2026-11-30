import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { pkgverOf, problemsOf, readVersions, setVersion } from './version.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const SCRIPT = fileURLToPath(new URL('./version.mjs', import.meta.url))

const roots: string[] = []
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))

function copyOfRepo() {
  const root = mkdtempSync(join(tmpdir(), 'version-'))
  roots.push(root)
  for (const file of ['apps/desktop/package.json', 'packaging/arch/PKGBUILD']) cpSync(join(REPO, file), join(root, file))
  return root
}

const check = (root: string, ...extra: string[]) => spawnSync(process.execPath, [SCRIPT, 'check', '--root', root, ...extra], { encoding: 'utf8' })
const vercmp = (a: string, b: string) => spawnSync('vercmp', [a, b], { encoding: 'utf8' })

describe('version', { timeout: 30_000 }, () => {
  it('finds the same version in package.json and the PKGBUILD', () => {
    expect(problemsOf(readVersions(REPO))).toEqual([])
  })

  it('sets both files and resets pkgrel', () => {
    const root = copyOfRepo()
    setVersion(root, '0.3.0-rc.2')
    const pkgbuild = readFileSync(join(root, 'packaging/arch/PKGBUILD'), 'utf8')
    expect(readVersions(root)).toEqual({ version: '0.3.0-rc.2', pkgver: '0.3.0rc.2' })
    expect(pkgbuild).toMatch(/^pkgrel=1$/m)
    expect(check(root, '--tag', 'v0.3.0-rc.2').status).toBe(0)
  })

  it('fails when the files disagree or the tag is not v<version>', () => {
    const root = copyOfRepo()
    setVersion(root, '0.3.0')
    expect(check(root, '--tag', 'v0.3.1').stderr).toContain('the tag must be v0.3.0')
    const pkgbuild = join(root, 'packaging/arch/PKGBUILD')
    cpSync(join(REPO, 'packaging/arch/PKGBUILD'), pkgbuild)
    const result = check(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('pkgver must be 0.3.0')
  })

  it('refuses a version pacman would order wrongly', () => {
    expect(() => setVersion(copyOfRepo(), '0.3.0-1')).toThrow('not x.y.z')
    expect(() => setVersion(copyOfRepo(), '0.3.0-rc..1')).toThrow('not x.y.z')
    expect(() => setVersion(copyOfRepo(), '0.2.00')).toThrow('not x.y.z')
    expect(() => setVersion(copyOfRepo(), '9007199254740992.0.0')).toThrow('not x.y.z')
    expect(() => setVersion(copyOfRepo(), '0.3.0-rc.01')).toThrow('not x.y.z')
    expect(problemsOf({ version: '0.3.0-RC1', pkgver: '0.3.0RC1' })).toHaveLength(1)
  })

  it.runIf(vercmp('1', '1').status === 0)('orders a prerelease below its release and above the one before', () => {
    const order: string[] = ['0.2.0', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.10', '0.3.0', '0.3.1'].map(pkgverOf)
    expect([...order].reverse().sort((a, b) => Number(vercmp(a, b).stdout))).toEqual(order)
  })
})
