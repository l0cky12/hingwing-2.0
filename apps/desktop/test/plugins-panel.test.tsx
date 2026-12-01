import type { CatalogPlugin, Plugin, PluginUpdated } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { afterChange, afterInstall, blockedWords, catalogKind, consentWords, installedKind, installedWords, pluginFacts, pluginNotes, removedWords, scanLine, updatedWords } from '../src/renderer/apps/plugins-view'

vi.mock('../src/renderer/store', () => ({ Epoch: {}, run: async () => ({ ok: true, value: undefined }), useTopic: () => undefined }))

const { Switch } = await import('../src/renderer/chrome/Switch')
const { OfferCard } = await import('../src/renderer/apps/Connectors')
const { InstalledPluginCard } = await import('../src/renderer/apps/InstalledPlugins')

const offered = (fields: Partial<CatalogPlugin> = {}): CatalogPlugin => ({
  name: 'mem0', description: 'Mem0 memory provider.', tier: 'community', category: 'memory', maintainer: 'mem0ai', version: '1.3.0', platforms: [], stars: 3, featured: null, repo: 'https://github.com/mem0ai/mem0', image: null,
  adds: { tools: [], hooks: [], middleware: [], needsEnv: [] }, knownIssues: [], docsUrl: '', ...fields
})
const card = (plugin: CatalogPlugin, installing: Parameters<typeof OfferCard>[0]['installing']) =>
  renderToStaticMarkup(<OfferCard plugin={plugin} installing={installing} onAsk={() => {}} onInstall={() => {}} onCancel={() => {}} />)
const buttons = (html: string) => Array.from(html.matchAll(/<button[^>]*aria-label="([^"]*)"([^>]*)>/g), ([, label, rest]) => (rest!.includes('disabled') ? `${label} (disabled)` : label))
const tile = (html: string) => /<span class="hub-tile"[^>]*>(.*?)<\/span><div class="hub-copy">/.exec(html)?.[1]
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ')

describe('a catalog plugin’s card', () => {
  it('offers Install, and holds it while another plugin installs', () => {
    expect(buttons(card(offered(), null))).toEqual(['Install mem0'])
    expect(buttons(card(offered(), { name: 'spotify', at: 'confirming' }))).toEqual(['Install mem0'])
    expect(buttons(card(offered(), { name: 'spotify', at: 'installing' }))).toEqual(['Install mem0 (disabled)'])
  })

  it('asks before an install, naming the repository and where it runs, and warns that a community plugin is unreviewed', () => {
    const confirming = card(offered(), { name: 'mem0', at: 'confirming' })
    expect(buttons(confirming)).toEqual(['Cancel installing mem0', 'Install mem0'])
    expect(text(confirming)).toContain("https://github.com/mem0ai/mem0 It runs on Hermes's computer. Community plugins come from independent developers.")
    const official = text(card(offered({ tier: 'official' }), { name: 'mem0', at: 'confirming' }))
    expect(official).toContain("It runs on Hermes's computer.")
    expect(official).not.toContain('reviewed')
    expect(text(card(offered(), null))).not.toContain("Hermes's computer")
  })

  it('shows its letter when it has no art', () => {
    expect(tile(card(offered(), null))).toBe('M')
  })

  it('draws nothing and asks for no art until the card is shown', () => {
    const image = vi.fn()
    vi.stubGlobal('window', { highwing: { image } })
    const html = card(offered({ image: 'https://raw.githubusercontent.com/mem0ai/mem0/main/banner.png' }), null)
    vi.unstubAllGlobals()
    expect(tile(html)).toBe('<span class="hub-art"></span>')
    expect(image).not.toHaveBeenCalled()
  })

  it('says Installing… with no button while its install runs', () => {
    const html = card(offered(), { name: 'mem0', at: 'installing' })
    expect(buttons(html)).toEqual([])
    expect(html).toContain('Installing…')
  })
})

describe('what a plugin card says', () => {
  it('names the tier, the category and any platforms a catalog plugin is limited to', () => {
    expect(catalogKind(offered())).toBe('Community · memory')
    expect(catalogKind(offered({ tier: 'verified', category: 'notes', platforms: ['macos'] }))).toBe('Verified · notes · macOS')
    expect(catalogKind(offered({ tier: 'official', category: '', platforms: ['linux', 'macos', 'windows', 'bsd'] }))).toBe('Official · Linux, macOS, Windows, bsd')
  })

  it('names an installed plugin’s version and where Hermes found it', () => {
    const plugin: Plugin = { name: 'kanban', key: 'kanban', version: '1.2.0', description: '', source: 'bundled', enabled: true, catalogName: null, updateAvailable: false, tools: [], notEnabled: false }
    expect(installedKind(plugin)).toBe('v1.2.0 · Bundled')
    expect(installedKind({ ...plugin, version: '' })).toBe('Bundled')
  })

  it('says what is left to do after an install', () => {
    const done = { name: 'spotify', enabled: true, restartRequired: false, missingEnv: [], warnings: [] }
    expect(installedWords(done)).toBe('Installed spotify.')
    expect(installedWords({ ...done, restartRequired: true })).toBe('Installed spotify. Restart Hermes to finish.')
    expect(installedWords({ ...done, missingEnv: ['SPOTIFY_CLIENT_ID'] })).toBe("Installed spotify. It needs SPOTIFY_CLIENT_ID set on Hermes's computer before it works.")
    expect(installedWords({ ...done, restartRequired: true, missingEnv: ['A', 'B', 'C'] })).toBe("Installed spotify. Restart Hermes to finish. It needs A, B and C set on Hermes's computer before it works.")
  })
})

describe('what the tab says after an install', () => {
  const done = { name: 'spotify', enabled: true, restartRequired: false, missingEnv: [], warnings: [] }
  const refused = { ok: false, refusal: { kind: 'rejected', message: 'enable refused: missing dependency' } } as const
  const listed = { ok: true, value: [] } as const
  const unread = { ok: false, refusal: { kind: 'rejected', message: 'Highwing is not connected to Hermes.' } } as const

  it('keeps Hermes’s words when the plugins read again', () => {
    expect(afterInstall({ ok: true, value: done }, listed)).toEqual({ ok: true, words: 'Installed spotify.' })
    expect(afterInstall(refused, listed)).toEqual({ ok: false, words: 'enable refused: missing dependency' })
  })

  it('alerts when Highwing could not read the plugins again, even after an install that worked', () => {
    expect(afterInstall({ ok: true, value: done }, unread)).toEqual({
      ok: false, words: "Installed spotify. Highwing couldn't read the plugins again: Highwing is not connected to Hermes. Open Connectors again to see them."
    })
  })
})

const installed = (fields: Partial<Plugin> = {}): Plugin => ({
  name: 'mem0', key: 'mem0', version: '1.3.0', description: 'Mem0 memory provider.', source: 'user', enabled: true, catalogName: 'mem0', updateAvailable: false, tools: [], notEnabled: false, ...fields
})

describe('an installed plugin’s notes', () => {
  it('says when an update is waiting and when Hermes lists it as never enabled', () => {
    expect(pluginNotes(installed())).toEqual([])
    expect(pluginNotes(installed({ updateAvailable: true }))).toEqual(['Update available'])
    expect(pluginNotes(installed({ notEnabled: true, enabled: false }))).toEqual(['Installed but not running'])
    expect(pluginNotes(installed({ updateAvailable: true, notEnabled: true }))).toEqual(['Update available', 'Installed but not running'])
  })
})

describe('an installed plugin’s details', () => {
  const entry = offered({ adds: { tools: ['mem0_search', 'mem0_add'], hooks: ['on_turn'], middleware: [], needsEnv: ['MEM0_API_KEY'] }, knownIssues: ['Slow first start.'], docsUrl: 'https://docs.example.com/mem0' })

  it('shows what the catalog says it adds and needs, and adds the tools Hermes lists to the catalog’s', () => {
    expect(pluginFacts(installed({ tools: ['mem0_search', 'mem0_forget'] }), entry)).toEqual({
      adds: [{ label: 'Tools', names: ['mem0_search', 'mem0_add', 'mem0_forget'] }, { label: 'Hooks', names: ['on_turn'] }],
      needsEnv: ['MEM0_API_KEY'], knownIssues: ['Slow first start.'], docs: 'https://docs.example.com/mem0', source: 'https://github.com/mem0ai/mem0', listedOnly: false
    })
  })

  it('shows only what Hermes lists for a plugin the catalog has no row for', () => {
    expect(pluginFacts(installed({ tools: ['spotify_play'], catalogName: null }), undefined)).toEqual({
      adds: [{ label: 'Tools', names: ['spotify_play'] }], needsEnv: [], knownIssues: [], docs: '', source: '', listedOnly: true
    })
  })
})

describe('what the tab says after an update or a removal', () => {
  const updated = (done: PluginUpdated) => done as Extract<PluginUpdated, { readonly kind: 'updated' | 'unchanged' }>

  it('says an update that changed nothing is up to date, and what is left to do after one that did', () => {
    expect(updatedWords(updated({ kind: 'unchanged', name: 'mem0' }))).toBe('mem0 is already up to date.')
    expect(updatedWords(updated({ kind: 'updated', name: 'mem0', restartRequired: false, warnings: [] }))).toBe('Updated mem0.')
    expect(updatedWords(updated({ kind: 'updated', name: 'mem0', restartRequired: true, warnings: ['Slow first start.'] }))).toBe('Updated mem0. Restart Hermes to finish. Slow first start.')
    expect(removedWords({ name: 'mem0' })).toBe('Removed mem0.')
  })

  it('says what the plugin would gain, and lists each scan finding with its place', () => {
    expect(consentWords('mem0', ['Tools: mem0_search', 'Hooks: on_turn'])).toBe('Updating mem0 would let it do more than it does now: Tools: mem0_search; Hooks: on_turn.')
    expect(consentWords('mem0', [])).toBe('Updating mem0 would let it do more than it does now.')
    expect(scanLine({ severity: 'high', where: 'x.py:3', words: 'Reads a key.' })).toBe('High: Reads a key. (x.py:3)')
    expect(scanLine({ severity: '', where: '', words: 'Reads a key.' })).toBe('Reads a key.')
    expect(blockedWords('mem0', 'dangerous')).toContain("won't update")
  })

  it('alerts when the plugins could not be read again', () => {
    expect(afterChange('Removed mem0.', { ok: true, value: [] })).toEqual({ ok: true, words: 'Removed mem0.' })
    expect(afterChange('Removed mem0.', { ok: false, refusal: { kind: 'rejected', message: 'Offline.' } })).toEqual({
      ok: false, words: "Removed mem0. Highwing couldn't read the plugins again: Offline. Open Connectors again to see them."
    })
  })
})

describe('an installed plugin’s card', () => {
  const noChanges = (more: Record<string, unknown> = {}) => ({ changes: new Map(), doing: null, lacks: { update: null, remove: null }, update: async () => {}, remove: async () => {}, askRemove: () => {}, dismiss: () => {}, ...more }) as never
  const card = (plugin: Plugin, more: { readonly shown?: boolean; readonly held?: boolean; readonly changes?: ReturnType<typeof noChanges>; readonly catalog?: CatalogPlugin } = {}) => renderToStaticMarkup(
    <InstalledPluginCard
      plugin={plugin} catalog={more.catalog} tile="M" later={false} shown={more.shown ?? false} onShow={() => {}} held={more.held ?? false} changes={more.changes ?? noChanges()} browse={() => {}}
    >
      <Switch aria-label={`Use ${plugin.name}`} />
    </InstalledPluginCard>
  )

  it('shows its notes and no actions until it is opened, and opens by its name as a button', () => {
    const html = card(installed({ updateAvailable: true, notEnabled: true }))
    expect(text(html)).toContain('Update available Installed but not running')
    expect(buttons(html)).toEqual(['mem0 details'])
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('plug-details')
  })

  it('offers Update and Remove in its details, with the catalog’s facts and links', () => {
    const html = card(installed(), { shown: true, catalog: offered({ adds: { tools: ['mem0_search'], hooks: [], middleware: [], needsEnv: ['MEM0_API_KEY'] }, docsUrl: 'https://docs.example.com/mem0' }) })
    expect(html).toContain('aria-expanded="true"')
    expect(buttons(html)).toEqual(['mem0 details', 'Open mem0 documentation', 'Open mem0 source', 'Update mem0', 'Remove mem0'])
    expect(text(html)).toContain('Adds tools mem0_search')
    expect(text(html)).toContain('Needs keys MEM0_API_KEY')
  })

  it('offers no Remove for a bundled plugin, and says what it has when the catalog does not know it', () => {
    const html = card(installed({ source: 'bundled', catalogName: null, tools: ['kanban_add'] }), { shown: true })
    expect(buttons(html)).toEqual(['mem0 details', 'Update mem0'])
    expect(text(html)).toContain('Adds tools kanban_add')
  })

  it('holds Update and Remove while another plugin action runs', () => {
    expect(buttons(card(installed(), { shown: true, held: true }))).toEqual(['mem0 details', 'Update mem0 (disabled)', 'Remove mem0 (disabled)'])
  })

  it('hides a button the Hermes can’t serve', () => {
    const html = card(installed(), { shown: true, changes: noChanges({ lacks: { update: "This Hermes can't update plugins.", remove: null } }) })
    expect(buttons(html)).toEqual(['mem0 details', 'Remove mem0'])
  })

  it('asks before removing, naming the plugin', () => {
    const html = card(installed(), { shown: true, changes: noChanges({ changes: new Map([['mem0', { at: 'asking-remove' }]]) }) })
    expect(text(html)).toContain('Remove mem0 from Hermes?')
    expect(buttons(html)).toEqual(['mem0 details', 'Cancel for mem0', 'Remove mem0 now', 'Update mem0'])
  })

  it('offers Update anyway for a consent and for a caution scan, and for no dangerous one', () => {
    const asked = (change: unknown) => buttons(card(installed(), { changes: noChanges({ changes: new Map([['mem0', change]]) }) }))
    expect(asked({ at: 'consent', gains: ['Tools: a'] })).toEqual(['mem0 details', 'Cancel for mem0', 'Update mem0 anyway'])
    expect(asked({ at: 'blocked', verdict: 'caution', findings: [], words: 'Look.' })).toEqual(['mem0 details', 'Cancel for mem0', 'Update mem0 anyway'])
    expect(asked({ at: 'blocked', verdict: 'dangerous', findings: [], words: 'No.' })).toEqual(['mem0 details', 'Cancel for mem0'])
  })

  it('shows Hermes’s words as an alert on the card, and Updating… while it runs', () => {
    const refused = card(installed(), { changes: noChanges({ changes: new Map([['mem0', { at: 'refused', words: 'Plugin is not a git checkout.' }]]) }) })
    expect(refused).toMatch(/role="alert">Plugin is not a git checkout\./)
    expect(text(card(installed(), { changes: noChanges({ doing: { key: 'mem0', at: 'updating' } }) }))).toContain('Updating…')
  })
})
