import type { ComputerUseStatus } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/store', () => ({ Epoch: {}, run: async () => ({ ok: true, value: undefined }), useTopic: () => undefined }))

const { ComputerUseNote, SetupNote } = await import('../src/renderer/apps/ComputerUse')

type Props = Parameters<typeof ComputerUseNote>[0]
type Setup = NonNullable<Props['setup']>

const READY: ComputerUseStatus = { at: 'installed', version: 'cua-driver 0.52.0', ready: true, canGrant: false, error: null, attention: [] }
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
const buttons = (html: string) => Array.from(html.matchAll(/<button([^>]*)>/g), ([, attrs]) => ({ label: /aria-label="([^"]*)"/.exec(attrs ?? '')?.[1], off: (attrs ?? '').includes('disabled=""') }))
const note = (state: Props['state'], setup: Setup | null = null) => renderToStaticMarkup(<ComputerUseNote state={state} setup={setup} onInstall={() => {}} onRecheck={() => {}} />)
const setupAt = (at: Setup['at'], extra: Partial<Setup> = {}): Setup => ({ toolset: 'computer_use', key: 'cua_driver', at, lines: [], whyStopped: null, ...extra })

describe('the computer use note under the switch', () => {
  it('says it is checking while Hermes answers, and draws no button', () => {
    const html = note({ at: 'reading' })
    expect(text(html)).toBe('Checking whether computer use is ready…')
    expect(buttons(html)).toEqual([])
  })

  it('says ready with the version, and offers only Check again', () => {
    const html = note({ at: 'read', status: READY })
    expect(text(html)).toBe('Ready · cua-driver 0.52.0 Check again')
    expect(buttons(html)).toEqual([{ label: 'Check computer use again', off: false }])
  })

  it('names each check that needs a look, under Ready or Not ready', () => {
    const attention = [{ label: 'X11 connection', status: 'fail', message: 'cannot open display :0' }, { label: 'AT-SPI', status: 'warn', message: 'no bus' }]
    expect(text(note({ at: 'read', status: { ...READY, ready: false, attention } }))).toBe('Not ready · cua-driver 0.52.0 X11 connection: cannot open display :0 AT-SPI: no bus Check again')
    expect(text(note({ at: 'read', status: { ...READY, attention: attention.slice(1) } }))).toBe('Ready · cua-driver 0.52.0 AT-SPI: no bus Check again')
  })

  it('says Highwing cannot tell, with the error Hermes gave', () => {
    expect(text(note({ at: 'read', status: { ...READY, ready: null, error: 'cua-driver permissions status timed out' } })))
      .toBe("Highwing can't tell if it is ready · cua-driver 0.52.0 cua-driver permissions status timed out Check again")
  })

  it('offers Install when cua-driver is missing, and holds it while an install runs', () => {
    expect(buttons(note({ at: 'read', status: { at: 'missing' } }))).toEqual([{ label: 'Install cua-driver', off: false }, { label: 'Check computer use again', off: false }])
    expect(text(note({ at: 'read', status: { at: 'missing' } }))).toContain("cua-driver isn't installed on this Hermes, so the bot can't use its computer yet.")
    expect(buttons(note({ at: 'read', status: { at: 'missing' } }, setupAt('running')))).toEqual([{ label: 'Install cua-driver', off: true }, { label: 'Check computer use again', off: true }])
  })

  it('leaves Install again to the install progress once an install has failed', () => {
    expect(buttons(note({ at: 'read', status: { at: 'missing' } }, setupAt('failed')))).toEqual([{ label: 'Check computer use again', off: false }])
  })

  it('draws no button for a system computer use does not run on', () => {
    const html = note({ at: 'read', status: { at: 'unsupported', platform: 'freebsd14' } })
    expect(text(html)).toBe("Computer use can't run on this Hermes's system (freebsd14).")
    expect(buttons(html)).toEqual([])
  })

  it("says why Highwing could not read it, in Hermes's words, and offers Check again unless this Hermes has no route", () => {
    const words = "This Hermes can't say whether computer use is ready."
    expect(text(note({ at: 'refused', words, retry: false }))).toBe(words)
    expect(buttons(note({ at: 'refused', words, retry: false }))).toEqual([])
    expect(text(note({ at: 'refused', words: "Highwing couldn't reach Hermes.", retry: true }))).toBe("Highwing couldn't reach Hermes. Check again")
  })
})

describe('the install progress', () => {
  const draw = (setup: Setup, again: (() => void) | null = () => {}) => renderToStaticMarkup(<SetupNote setup={setup} onAgain={again} />)

  it('says it started, then shows the newest eight log lines while it runs', () => {
    expect(text(draw(setupAt('starting')))).toBe('Starting the cua-driver install…')
    const lines = Array.from({ length: 10 }, (_, at) => `step ${at + 1}`)
    const html = draw(setupAt('running', { lines }))
    expect(text(html)).toBe('Installing cua-driver… step 3 step 4 step 5 step 6 step 7 step 8 step 9 step 10')
    expect(html).toContain('aria-label="cua-driver install log"')
  })

  it('says it finished, and keeps the log', () => {
    expect(text(draw(setupAt('done', { lines: ['Installed cua-driver'] })))).toBe('Installed cua-driver. Installed cua-driver')
  })

  it('says why a stopped install did not finish, and offers Install again for computer use only', () => {
    const failed = setupAt('failed', { lines: ['curl: (22) 404'], whyStopped: 'It stopped with exit code 22.' })
    expect(text(draw(failed))).toBe("The cua-driver install didn't finish. It stopped with exit code 22. curl: (22) 404 Install again")
    expect(buttons(draw(failed))).toEqual([{ label: 'Install cua-driver again', off: false }])
    expect(buttons(draw(failed, null))).toEqual([])
  })

  it('names a setup key Highwing does not know by the key', () => {
    expect(text(draw({ ...setupAt('running'), toolset: 'browser', key: 'agent_browser' }))).toBe('Installing agent_browser…')
  })
})
