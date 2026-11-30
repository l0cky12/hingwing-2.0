import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import type { UpdateCheck, UpdateWay } from '../src/ipc-contract'

const topics = vi.hoisted(() => ({ values: {} as Record<string, unknown>, ran: [] as unknown[] }))

// The hooks rest at their first value, so a test can call a component as a function and press what it draws.
vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useId: () => 'id',
  useState: (initial: unknown) => [initial, () => {}]
}))

vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async (command: unknown) => (topics.ran.push(command), { ok: true, value: undefined }),
  useTopic: (topic: string) => topics.values[topic]
}))

const { UpdateNotice } = await import('../src/renderer/chrome/UpdateNotice')
const { UpdateRow } = await import('../src/renderer/setup/UpdateRow')
const { noticeOf, updateWords } = await import('../src/renderer/setup/update-view')

const AVAILABLE: UpdateCheck = { state: 'available', version: '0.2.0', notes: '## New\n- **Faster** chats', url: 'https://github.com/l0cky12/hingwing-2.0/releases/tag/v0.2.0' }
const READY: UpdateCheck = { ...AVAILABLE, state: 'ready' }
const show = (check: UpdateCheck, way: UpdateWay = 'pacman') => (topics.values = { update: { running: '0.1.0', way, check } })
function press(node: ReactNode, name: string): void {
  if (Array.isArray(node)) return node.forEach(child => press(child, name))
  if (!isValidElement(node)) return
  const { type, props } = node as ReactElement<{ children?: ReactNode; onClick?: () => void }>
  if (typeof type === 'function') return press((type as (props: object) => ReactNode)(props), name)
  if (type === 'button' && props.children === name) props.onClick?.()
  press(props.children, name)
}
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
    ['up to date', { state: 'current' }],
    ['off', { state: 'off' }],
    ['checking', { state: 'checking' }],
    ['failed', { state: 'failed', problem: 'offline' }]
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
    expect(noticeOf(AVAILABLE, { state: 'available', version: '0.2.0' })).toBeNull()
    expect(noticeOf({ ...AVAILABLE, version: '0.3.0' } as UpdateCheck, { state: 'available', version: '0.2.0' })).toMatchObject({ version: '0.3.0' })
  })

  it('comes back once the release the user put away is ready to install', () => {
    expect(noticeOf(READY, { state: 'available', version: '0.2.0' })).toBe(READY)
    expect(noticeOf(READY, { state: 'ready', version: '0.2.0' })).toBeNull()
  })
})

describe('what Settings says of the last check', () => {
  it.each([
    [{ state: 'current' }, 'Highwing is up to date.'],
    [AVAILABLE, 'Highwing 0.2.0 is available.'],
    [{ state: 'failed', problem: 'offline' }, "Highwing couldn't check for updates because it is offline. The installed version keeps working."],
    [{ state: 'failed', problem: 'rate-limited' }, 'GitHub asked it to wait'],
    [{ state: 'failed', problem: 'unreadable' }, "Highwing couldn't read the answer about updates."],
    [{ state: 'off' }, 'Checking for updates is off.']
  ] as const)('says %j in words', (check, words) => {
    expect(updateWords(check, 'pacman')).toContain(words)
  })
})

describe('the update notice on the installer way', () => {
  it('says Highwing is downloading an available release, with no pacman and no restart', () => {
    show(AVAILABLE, 'installer')
    const html = renderToStaticMarkup(<UpdateNotice />)
    expect(html).toContain('<strong>Highwing 0.2.0 is available.</strong> Highwing is downloading it.')
    expect(html).not.toContain('pacman')
    expect(html).not.toContain('Restart to update')
    expect(html).toContain('Release page')
  })

  it('says a downloaded release is ready and offers Restart to update', () => {
    show(READY, 'installer')
    const html = renderToStaticMarkup(<UpdateNotice />)
    expect(html).toContain('<strong>Highwing 0.2.0 is ready.</strong> It installs the next time you quit Highwing.')
    expect(html).toContain('>Restart to update</button>')
    expect(html).toContain('What changed')
    expect(html).toContain('Dismiss')
  })

  it('sends installUpdate when Restart to update is pressed', () => {
    show(READY, 'installer')
    topics.ran = []
    press(<UpdateNotice />, 'Restart to update')
    expect(topics.ran).toEqual([{ do: 'installUpdate' }])
  })
})

describe('what Settings says on the installer way', () => {
  it.each([
    [AVAILABLE, 'Highwing 0.2.0 is available. Highwing is downloading it.'],
    [READY, 'Highwing 0.2.0 is ready. It installs the next time you quit Highwing.'],
    [{ state: 'failed', problem: 'download' }, "Highwing couldn't download the new version. It will try again later, and the installed version keeps working."]
  ] as const)('says %j in words', (check, words) => {
    expect(updateWords(check, 'installer')).toBe(words)
  })

  it('says Highwing installs updates itself, not that it never does', () => {
    show({ state: 'current' }, 'installer')
    const html = renderToStaticMarkup(<UpdateRow />)
    expect(html).toContain('It downloads a new version and installs it when you quit Highwing.')
    expect(html).not.toContain('It never installs anything itself.')
  })

  it('puts Restart to update in place of Check now once a release is ready', () => {
    show(READY, 'installer')
    const html = renderToStaticMarkup(<UpdateRow />)
    expect(html).toContain('Running 0.1.0. Highwing 0.2.0 is ready.')
    expect(html).toContain('Restart to update')
    expect(html).not.toContain('Check now')
    topics.ran = []
    press(<UpdateRow />, 'Restart to update')
    expect(topics.ran).toEqual([{ do: 'installUpdate' }])
  })
})

describe('the update row', () => {
  it('says on the pacman way that Highwing never installs anything itself', () => {
    show({ state: 'current' })
    expect(renderToStaticMarkup(<UpdateRow />)).toContain('It never installs anything itself.')
  })

  it('has the switch on with the running version, the result and Check now', () => {
    show({ state: 'current' })
    const html = renderToStaticMarkup(<UpdateRow />)
    expect(html).toContain('Check for updates')
    expect(switchOf(html)).toContain('checked')
    expect(html).toContain('Running 0.1.0. Highwing is up to date.')
    expect(html).toContain('Check now')
  })

  it('says a failed check in words and keeps Check now', () => {
    show({ state: 'failed', problem: 'offline' })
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
