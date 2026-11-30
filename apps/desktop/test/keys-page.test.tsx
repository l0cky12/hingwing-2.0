import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bridge, KeyBindings, Push } from '../src/ipc-contract'

vi.mock('../src/renderer/store', () => ({ Epoch: {}, run: async () => ({ ok: true, value: undefined }), useTopic: () => undefined }))

const { watchKeyBindings } = await import('../src/renderer/keys')
const { KeysPage } = await import('../src/renderer/setup/KeysPage')

let onPush: ((push: Push<'keyBindings'>) => void) | null = null
watchKeyBindings(((_topic: string, listener: (push: Push<'keyBindings'>) => void) => (onPush = listener, () => {})) as Bridge['watch'])
const bind = (full: KeyBindings) => onPush!({ topic: 'keyBindings', rev: 1, full })
const page = () => renderToStaticMarkup(<KeysPage ids="k" Heading="h3" off={() => false} />)
const rowOf = (html: string, label: string) => new RegExp(`<p class="label">${label}</p>.*?</div></div>`).exec(html)?.[0] ?? ''

afterEach(() => bind({}))

describe('the Keyboard shortcuts page of Settings', () => {
  it('draws each shortcut’s keys as a button that changes them, with no reset while nothing changed', () => {
    const html = page()
    expect(rowOf(html, 'Command palette')).toContain('<button type="button" class="rebind" data-shortcut="palette" aria-label="Command palette, Ctrl+K. Change"><kbd>Ctrl</kbd><kbd>K</kbd></button>')
    expect(html).not.toContain('>Reset<')
    expect(html).toMatch(/<button type="button" class="btn" disabled="">Reset all shortcuts<\/button>/)
  })

  it('draws a changed shortcut with its new keys and a reset, and one whose keys were taken as Not set', () => {
    bind({ palette: { mod: 'command', shift: false, key: 'l' }, addSelection: null })
    const html = page()
    expect(rowOf(html, 'Command palette')).toContain('aria-label="Command palette, Ctrl+L. Change"><kbd>Ctrl</kbd><kbd>L</kbd></button><button type="button" class="btn" aria-label="Reset Command palette">Reset</button>')
    expect(rowOf(html, 'Quote the selected text in the message box')).toContain('aria-label="Quote the selected text in the message box, not set. Change"><span class="unset">Not set</span></button>')
    expect(html).toMatch(/<button type="button" class="btn">Reset all shortcuts<\/button>/)
  })
})
