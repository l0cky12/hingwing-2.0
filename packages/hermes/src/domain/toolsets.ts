/** One of Hermes's toolsets: a named group of tools a chat can use. `toolCount` is Hermes's count, which `tools` may not reach. */
export interface Toolset {
  readonly name: string
  /** Hermes's label ("Web Search & Scraping"). `tools.list` sends none, so it is `name` there. */
  readonly label: string
  /** The platform of a toolset that is not for the chat ("Discord"), else null. */
  readonly place: string | null
  readonly description: string
  readonly tools: readonly string[]
  readonly toolCount: number
  readonly enabled: boolean
}

/** What the Tools tab reads. `locked` null: every toolset has a switch. Otherwise the words that say why none has. */
export interface ToolsetsRead {
  readonly toolsets: readonly Toolset[]
  readonly locked: string | null
}

export interface ToolsetSwitched {
  readonly name: string
  readonly enabled: boolean
  /** The setup key Hermes started in the background because the toolset needs an install (`cua_driver`), else null. */
  readonly setup: string | null
}

/** Hermes's dashboard routes (hermes_cli/web_routers/tools.py:224-336). `PUT` takes `{ enabled }` and writes only the profile the request names. */
export const TOOLSETS_PATH = '/api/tools/toolsets'
export const toolsetPath = (name: string): string => `${TOOLSETS_PATH}/${encodeURIComponent(name)}`

type Obj = Readonly<Record<string, unknown>>
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)
const words = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

/**
 * The rows of `GET /api/tools/toolsets` (tools.py:224-271), whose `platform` is `cli` for the chat's toolsets. A row with no name is
 * dropped, and a blank tool name with it. null: the body is not a list.
 */
export function parseBotToolsets(body: unknown): readonly Toolset[] | null {
  if (!Array.isArray(body)) return null
  return body.filter(isObject).flatMap(row => {
    const name = words(row.name)
    if (name === null) return []
    const tools = (Array.isArray(row.tools) ? row.tools : []).flatMap(tool => words(tool) ?? [])
    const platform = words(row.platform)
    return [{
      name,
      label: words(row.label) ?? name,
      place: platform === null || platform === 'cli' ? null : words(row.platform_label) ?? platform,
      description: words(row.description) ?? '',
      tools,
      toolCount: tools.length,
      enabled: row.enabled === true
    }]
  })
}

/**
 * Toolsets whose tools reach the web without `web` (Hermes's toolsets.py), so turning `web` off leaves them reaching it. With `web` off, a bot
 * asked to search ran `terminal` to read news feeds. Tool servers reach it too, and the switch leaves them alone (tools.py:296).
 */
const ALSO_REACH_THE_WEB: ReadonlySet<string> = new Set(['browser', 'terminal', 'code_execution', 'computer_use', 'x_search'])

const inWords = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/** What the `web` row says under its description: what still reaches the web with it off. null: the list has no `web`. */
export function webNote(toolsets: readonly Toolset[]): string | null {
  if (!toolsets.some(toolset => toolset.name === 'web' && toolset.place === null)) return null
  const still = toolsets.filter(toolset => toolset.enabled && toolset.place === null && ALSO_REACH_THE_WEB.has(toolset.name)).map(toolset => toolset.label)
  const lead = 'Off stops web search and page reading.'
  return still.length === 0 ? `${lead} Tool servers may still reach the web.` : `${lead} ${inWords(still)} can still reach the web, and so may tool servers.`
}

/** What the `PUT` answered: `{ ok: true, name, platform, enabled, post_setup_started }` (tools.py:274-336). null: no such reply. */
export function parseToolsetSwitched(body: unknown, asked: Pick<ToolsetSwitched, 'name' | 'enabled'>): ToolsetSwitched | null {
  if (!isObject(body) || body.ok !== true) return null
  return { name: words(body.name) ?? asked.name, enabled: typeof body.enabled === 'boolean' ? body.enabled : asked.enabled, setup: words(body.post_setup_started) }
}
