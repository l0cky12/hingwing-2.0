import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

describe('the Arch PKGBUILD', () => {
  it('bundles the Electron version the desktop app is built and tested against', () => {
    const { devDependencies } = JSON.parse(read('apps/desktop/package.json'))
    const pinned = read('packaging/arch/PKGBUILD').match(/^_electron=(.*)$/m)?.[1]
    expect(pinned, 'Set _electron in packaging/arch/PKGBUILD to the electron version in apps/desktop/package.json, and its zip sha256 in sha256sums.').toBe(devDependencies.electron)
  })
})
