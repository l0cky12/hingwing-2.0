import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_ID } from '../apps/desktop/src/main/app-id'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

describe('the Windows installer config', () => {
  it('packages the Electron version the desktop app is built and tested against', () => {
    const { devDependencies } = JSON.parse(read('apps/desktop/package.json'))
    expect(read('packaging/windows/electron-builder.yml')).toMatch(new RegExp(`^electronVersion: ${devDependencies.electron.replaceAll('.', '\\.')}$`, 'm'))
  })

  it('gives the Start menu shortcut the app ID the app runs under, so its notifications show', () => {
    expect(read('packaging/windows/electron-builder.yml')).toMatch(new RegExp(`^appId: ${APP_ID.replaceAll('.', '\\.')}$`, 'm'))
  })
})
