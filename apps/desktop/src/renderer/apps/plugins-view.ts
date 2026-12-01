import type { CatalogPlugin, CatalogTier, CommandOutcome, Plugin, PluginInstalled, PluginRemoved, PluginUpdated, ScanFinding } from '@highwing/hermes/domain'

export const AVAILABLE_PAGE = 60

const TIER_WORDS: { readonly [T in CatalogTier]: string } = { official: 'Official', verified: 'Verified', community: 'Community' }
const PLATFORM_WORDS: Readonly<Record<string, string>> = { linux: 'Linux', macos: 'macOS', windows: 'Windows' }

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
const andList = (words: readonly string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

export const installedKind = (plugin: Plugin) => [plugin.version === '' ? '' : `v${plugin.version}`, capital(plugin.source)].filter(Boolean).join(' · ')

export const catalogKind = (plugin: CatalogPlugin) =>
  [TIER_WORDS[plugin.tier], plugin.category, plugin.platforms.map(platform => PLATFORM_WORDS[platform] ?? platform).join(', ')].filter(Boolean).join(' · ')

export const askWords = (plugin: CatalogPlugin) =>
  plugin.tier === 'community' ? "It runs on Hermes's computer. Community plugins come from independent developers." : "It runs on Hermes's computer."

export function installedWords({ name, restartRequired, missingEnv }: PluginInstalled): string {
  return [
    `Installed ${name}.`,
    restartRequired ? 'Restart Hermes to finish.' : '',
    missingEnv.length === 0 ? '' : `It needs ${andList(missingEnv)} set on Hermes's computer before it works.`
  ].filter(Boolean).join(' ')
}

/** What the tab says once an install settles and the plugins were read again. A list Highwing could not read makes it an alert. */
export function afterInstall(installed: CommandOutcome<PluginInstalled>, listed: CommandOutcome<unknown>): { readonly ok: boolean; readonly words: string } {
  const words = installed.ok ? installedWords(installed.value) : installed.refusal.message
  return listed.ok ? { ok: installed.ok, words } : { ok: false, words: `${words} Highwing couldn't read the plugins again: ${listed.refusal.message} Open Connectors again to see them.` }
}

/** What an installed plugin's card says under its description, before it is opened. */
export function pluginNotes(plugin: Plugin): readonly string[] {
  return [plugin.updateAvailable ? 'Update available' : '', plugin.notEnabled ? 'Installed but not running' : ''].filter(Boolean)
}

export interface PluginFacts {
  /** What it adds to the bot, by kind, leaving out a kind that has none. */
  readonly adds: readonly { readonly label: string; readonly names: readonly string[] }[]
  readonly needsEnv: readonly string[]
  readonly knownIssues: readonly string[]
  readonly docs: string
  readonly source: string
  /** The catalog has no row for it, so only what `list` gives is here. */
  readonly listedOnly: boolean
}

const joined = (...lists: readonly (readonly string[])[]) => [...new Set(lists.flat())]

/** The details of an installed plugin: the catalog's facts, with the tools `list` names added to the catalog's, and only `list`'s when the catalog has no row for it. */
export function pluginFacts(plugin: Plugin, catalog: CatalogPlugin | undefined): PluginFacts {
  const adds = [
    { label: 'Tools', names: joined(catalog?.adds.tools ?? [], plugin.tools) },
    { label: 'Hooks', names: catalog?.adds.hooks ?? [] },
    { label: 'Middleware', names: catalog?.adds.middleware ?? [] }
  ].filter(kind => kind.names.length > 0)
  return { adds, needsEnv: catalog?.adds.needsEnv ?? [], knownIssues: catalog?.knownIssues ?? [], docs: catalog?.docsUrl ?? '', source: catalog?.repo ?? '', listedOnly: catalog === undefined }
}

const sentences = (words: readonly string[]) => words.filter(Boolean).join(' ')

export const removeWords = (plugin: Plugin) => `Remove ${plugin.name} from Hermes? It stops running and its files are deleted from Hermes's computer.`

export const consentWords = (name: string, gains: readonly string[]) =>
  gains.length === 0 ? `Updating ${name} would let it do more than it does now.` : `Updating ${name} would let it do more than it does now: ${gains.join('; ')}.`

export const scanLine = ({ severity, where, words }: ScanFinding) => [severity === '' ? '' : `${capital(severity)}:`, words, where === '' ? '' : `(${where})`].filter(Boolean).join(' ')

export const blockedWords = (name: string, verdict: 'caution' | 'dangerous') =>
  verdict === 'caution' ? `Hermes's scan found something in the new ${name} that needs a look. It didn't update.` : `Hermes's scan found something dangerous in the new ${name}, so it won't update it.`

/** What the tab says once an update that went through settles. A refusal Hermes sent before changing anything is the card's alert, not this. */
export function updatedWords(done: Extract<PluginUpdated, { readonly kind: 'updated' | 'unchanged' }>): string {
  return done.kind === 'unchanged' ? `${done.name} is already up to date.` : sentences([`Updated ${done.name}.`, done.restartRequired ? 'Restart Hermes to finish.' : '', ...done.warnings])
}

export const removedWords = ({ name }: PluginRemoved) => `Removed ${name}.`

/** What the tab says once an update or a removal settles and the plugins were read again. A list Highwing could not read makes it an alert. */
export function afterChange(words: string, listed: CommandOutcome<unknown>): { readonly ok: boolean; readonly words: string } {
  return listed.ok ? { ok: true, words } : { ok: false, words: `${words} Highwing couldn't read the plugins again: ${listed.refusal.message} Open Connectors again to see them.` }
}
