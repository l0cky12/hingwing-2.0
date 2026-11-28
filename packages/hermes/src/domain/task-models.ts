import type { ModelId, ModelRef } from './session'

/** Hermes's dashboard routes for a bot's side tasks (hermes_cli/web_routers/models.py:242-451). */
export const TASK_MODELS_PATH = '/api/model/auxiliary'
export const SET_MODEL_PATH = '/api/model/set'

/** Where a side task sends its work. */
export type TaskRoute =
  /** Provider auto or empty: the bot's default model, or the base task's for a plugin task that builds on one. */
  | { readonly on: 'auto' }
  /** A provider and model with no address. An empty `model.id` is that provider's own default. */
  | { readonly on: 'model'; readonly model: ModelRef }
  /** A custom endpoint (`base_url` set). Highwing shows it and does not change it. */
  | { readonly on: 'endpoint'; readonly model: string; readonly address: string }

export interface TaskModel {
  /** Hermes's key, sent back on a pick. */
  readonly task: string
  readonly label: string
  readonly hint: string
  /** The plugin that registered the task, or null for a built-in. */
  readonly plugin: string | null
  readonly route: TaskRoute
  /** A plugin task registered to build on another: that task's label, and the model it resolves to now (null: the bot's default model). null for every other task. */
  readonly follows: { readonly label: string; readonly now: ModelRef | null } | null
}

/** Hermes sends no label for a built-in (`_AUX_TASK_SLOTS`, web_server_config.py:444). */
const BUILT_IN: Readonly<Record<string, { readonly label: string; readonly hint: string }>> = {
  vision: { label: 'Vision', hint: 'Looks at images.' },
  compression: { label: 'Compression', hint: 'Shrinks a long chat so it still fits.' },
  approval: { label: 'Approval', hint: 'Decides what smart approval lets through.' },
  mcp: { label: 'MCP', hint: 'Routes calls to tool servers.' },
  title_generation: { label: 'Titles', hint: "Writes each chat's title." },
  review: { label: 'Review', hint: 'The reviewer /review starts.' },
  voice_chat: { label: 'Voice chat', hint: 'Speaks replies in voice mode.' },
  triage_specifier: { label: 'Triage specifier', hint: 'Turns a one-line task on the task board into a spec.' },
  kanban_decomposer: { label: 'Kanban decomposer', hint: 'Splits a task on the task board into smaller ones.' },
  profile_describer: { label: 'Bot descriptions', hint: 'Writes a short description of the bot.' },
  curator: { label: 'Curator', hint: "Reviews how the bot's skills get used." }
}

type Obj = Readonly<Record<string, unknown>>
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)
const words = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

const keyWords = (key: string): string => {
  const spaced = key.replaceAll('_', ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

const labelOf = (key: string, row: Obj | null): string => words(row?.label) ?? BUILT_IN[key]?.label ?? keyWords(key)

/** null: the provider is auto, blank or missing. */
function modelOf(provider: unknown, model: unknown): ModelRef | null {
  const slug = words(provider)
  if (slug === null || slug === 'auto') return null
  return { id: (typeof model === 'string' ? model.trim() : '') as ModelId, provider: slug }
}

/**
 * The tasks of `GET /api/model/auxiliary`, in Hermes's order. A row with no task key is dropped.
 * null: the body is not `{ tasks: [...] }`.
 */
export function parseTaskModels(body: unknown): readonly TaskModel[] | null {
  if (!isObject(body) || !Array.isArray(body.tasks)) return null
  const rows = body.tasks.filter(isObject).flatMap(row => {
    const task = words(row.task)
    return task === null ? [] : [[task, row] as const]
  })
  const byKey = new Map(rows)
  return rows.map(([task, row]): TaskModel => {
    const address = words(row.base_url)
    const model = modelOf(row.provider, row.model)
    const route: TaskRoute = address !== null ? { on: 'endpoint', model: words(row.model) ?? '', address } : model === null ? { on: 'auto' } : { on: 'model', model }
    const base = words(row.inherit_from)
    const effective = isObject(row.effective) ? modelOf(row.effective.provider, row.effective.model) : null
    return {
      task,
      label: labelOf(task, row),
      hint: words(row.hint) ?? BUILT_IN[task]?.hint ?? '',
      plugin: words(row.plugin),
      route,
      follows: base === null ? null : { label: labelOf(base, byKey.get(base) ?? null), now: effective }
    }
  })
}
