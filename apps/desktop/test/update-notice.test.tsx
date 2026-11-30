import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { UpdateCheck } from '../src/ipc-contract'

const topics = vi.hoisted(() => ({ values: {} as Record<string, unknown> }))

vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async () => ({ ok: true, value: undefined }),
  useTopic: (topic: string) => topics.values[topic]
}))

const { UpdateNotice } = await import('../src/renderer/chrome/UpdateNotice')
const { UpdateRow } = await import('../src/renderer/setup/UpdateRow')
const { noticeOf, updateWords } = await import('../src/renderer/setup/update-view')

const AVAILABLE: UpdateCheck = { state: 'available', version: '0.2.0', notes: '## New\n- **Faster** chats', url: 'https://github.com/l0cky12/hingwing-2.0/releases/tag/v0.2.0', checkedAt: 5 }
const show = (check: UpdateCheck) => (topics.values = { update: { running: '0.1.0', check } })
const switchOf = (html: string) => /<input[^>]*role="switch"[^>]*>/.exec(html)![0]

describe('the update notice', () => {
  it('names the version, the install step and the release page', () => {
    show(AVAILABLE)
    const html = renderToStaticMarkup(<UpdateNotice />)
    expect(html).toContain('Highwing 0.2.0 is available.')
    expect(html).toContain('sudo pacman -Syu')
    expect(html).toContain('then restart Highwing.')
    expect(html).toContain('href="https://github.com/l0cky12/hingwing-2.0/releases/tag/v0.2.0"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('What changed')
    expect(html).toContain('Dismiss')
  })

  it('keeps the notes shut until they are asked for', () => {
    show(AVAILABLE)
    expect(renderToStaticMarkup(<UpdateNotice />)).not.toContain('Faster')
  })

  it('has no notes button for a release with no notes', () => {
    show({ ...AVAILABLE, notes: ' \n' } as UpdateCheck)
    expect(renderToStaticMarkup(<UpdateNotice />)).not.toContain('What changed')
  })

  it.each([
    ['up to date', { state: 'current', version: '0.1.0', checkedAt: 1 }],
    ['off', { state: 'off' }],
    ['checking', { state: 'checking' }],
    ['failed', { state: 'failed', problem: 'offline', checkedAt: 1 }]
  ] as const)('shows nothing while %s', (_, check) => {
    show(check)
    expect(renderToStaticMarkup(<UpdateNotice />)).toBe('')
  })

  it('shows nothing before main has said anything', () => {
    topics.values = {}
    expect(renderToStaticMarkup(<UpdateNotice />)).toBe('')
  })
})

describe('which release a notice is for', () => {
  it('is the available one', () => {
    expect(noticeOf(AVAILABLE, null)).toBe(AVAILABLE)
  })

  it('is none for the version the user put away, and the next one shows again', () => {
    expect(noticeOf(AVAILABLE, '0.2.0')).toBeNull()
    expect(noticeOf({ ...AVAILABLE, version: '0.3.0' } as UpdateCheck, '0.2.0')).toMatchObject({ version: '0.3.0' })
  })
})

describe('what Settings says of the last check', () => {
  it.each([
    [{ state: 'current', version: '0.1.0', checkedAt: 1 }, 'Highwing is up to date.'],
    [AVAILABLE, 'Highwing 0.2.0 is available.'],
    [{ state: 'failed', problem: 'offline', checkedAt: 1 }, "Highwing couldn't check for updates because it is offline. The installed version keeps working."],
    [{ state: 'failed', problem: 'rate-limited', checkedAt: 1 }, 'GitHub asked it to wait'],
    [{ state: 'failed', problem: 'unreadable', checkedAt: 1 }, "Highwing couldn't read the answer about updates."],
    [{ state: 'off' }, 'Checking for updates is off.']
  ] as const)('says %j in words', (check, words) => {
    expect(updateWords(check)).toContain(words)
  })
})

describe('the update row', () => {
  it('has the switch on with the running version, the result and Check now', () => {
    show({ state: 'current', version: '0.1.0', checkedAt: 1 })
    const html = renderToStaticMarkup(<UpdateRow />)
    expect(html).toContain('Check for updates')
    expect(switchOf(html)).toContain('checked')
    expect(html).toContain('Running 0.1.0. Highwing is up to date.')
    expect(html).toContain('Check now')
  })

  it('says a failed check in words and keeps Check now', () => {
    show({ state: 'failed', problem: 'offline', checkedAt: 1 })
    const html = renderToStaticMarkup(<UpdateRow />)
    expect(html).toContain("Highwing couldn&#x27;t check for updates because it is offline. The installed version keeps working.")
    expect(html).toContain('Check now')
  })

  it('turns Check now off while checking', () => {
    show({ state: 'checking' })
    expect(/<button[^>]*disabled[^>]*>Check now/.test(renderToStaticMarkup(<UpdateRow />))).toBe(true)
  })

  it('has the switch off and no Check now when the check is off', () => {
    show({ state: 'off' })
    const html = renderToStaticMarkup(<UpdateRow />)
    expect(switchOf(html)).not.toContain('checked')
    expect(html).toContain('Checking for updates is off.')
    expect(html).not.toContain('Check now')
  })
})
