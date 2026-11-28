import type { BotModelSettings, CommandOutcome, ModelOption, TaskModel } from '@highwing/hermes/domain'

export type ModelRow = 'main' | 'backup' | 'reset' | `task:${string}`

export type ModelsRead =
  | { readonly at: 'reading' }
  | { readonly at: 'read'; readonly settings: BotModelSettings }
  | { readonly at: 'refused'; readonly words: string; readonly unsupported: boolean }

export type TaskModelsRead =
  | { readonly at: 'reading' }
  | { readonly at: 'read'; readonly tasks: readonly TaskModel[] }
  | { readonly at: 'refused'; readonly words: string; readonly unsupported: boolean }

export interface ModelsState {
  readonly read: ModelsRead
  readonly tasks: TaskModelsRead
  readonly saving: ModelRow | null
  /** A costly pick Hermes wants a second yes for, asked under the row that made it. */
  readonly confirm: { readonly row: ModelRow; readonly model: ModelOption; readonly message: string } | null
  readonly problem: { readonly row: ModelRow; readonly words: string } | null
}

export type ModelsEvent =
  | { readonly on: 'otherBot' }
  | { readonly on: 'read'; readonly outcome: CommandOutcome<BotModelSettings> }
  | { readonly on: 'tasksRead'; readonly outcome: CommandOutcome<readonly TaskModel[]> }
  | { readonly on: 'saving'; readonly row: ModelRow }
  | { readonly on: 'saved' }
  | { readonly on: 'confirm'; readonly row: ModelRow; readonly model: ModelOption; readonly message: string }
  | { readonly on: 'keep' }
  | { readonly on: 'failed'; readonly row: ModelRow; readonly words: string }

export const FIRST_MODELS: ModelsState = { read: { at: 'reading' }, tasks: { at: 'reading' }, saving: null, confirm: null, problem: null }

export function nextModels(state: ModelsState, event: ModelsEvent): ModelsState {
  switch (event.on) {
    case 'otherBot': return FIRST_MODELS
    case 'read': {
      const { outcome } = event
      return { ...state, read: outcome.ok ? { at: 'read', settings: outcome.value } : { at: 'refused', words: outcome.refusal.message, unsupported: outcome.refusal.kind === 'unsupported' } }
    }
    case 'tasksRead': {
      const { outcome } = event
      return { ...state, tasks: outcome.ok ? { at: 'read', tasks: outcome.value } : { at: 'refused', words: outcome.refusal.message, unsupported: outcome.refusal.kind === 'unsupported' } }
    }
    case 'saving': return { ...state, saving: event.row, confirm: null, problem: null }
    case 'saved': return { ...state, saving: null }
    case 'confirm': return { ...state, saving: null, confirm: { row: event.row, model: event.model, message: event.message } }
    case 'keep': return { ...state, confirm: null }
    case 'failed': return { ...state, saving: null, problem: { row: event.row, words: event.words } }
  }
}

export const NOT_CONNECTED = 'Connect to Hermes to choose models.'

export type ModelsSection =
  | { readonly show: 'note'; readonly words: string }
  | { readonly show: 'reading' }
  | { readonly show: 'failed'; readonly words: string }
  | { readonly show: 'models'; readonly settings: BotModelSettings }

export function modelsSectionOf(bot: string, read: ModelsRead): ModelsSection {
  if (read.at === 'reading') return { show: 'reading' }
  if (read.at === 'refused') return read.unsupported ? { show: 'note', words: read.words } : { show: 'failed', words: read.words }
  return read.settings.options.length === 0 ? { show: 'note', words: `This Hermes lists no models for ${bot}.` } : { show: 'models', settings: read.settings }
}

export const moreBackups = (more: number): string =>
  `Hermes also has ${more} more ${more === 1 ? 'backup' : 'backups'} set outside Highwing. No backup removes them all.`

export type TaskSection =
  | { readonly show: 'note'; readonly words: string }
  | { readonly show: 'reading' }
  | { readonly show: 'failed'; readonly words: string }
  | { readonly show: 'tasks'; readonly tasks: readonly TaskModel[] }

export function taskSectionOf(bot: string, read: TaskModelsRead): TaskSection {
  if (read.at === 'reading') return { show: 'reading' }
  if (read.at === 'refused') return read.unsupported ? { show: 'note', words: read.words } : { show: 'failed', words: read.words }
  return read.tasks.length === 0 ? { show: 'note', words: `This Hermes lists no side tasks for ${bot}.` } : { show: 'tasks', tasks: read.tasks }
}

export const taskRow = (task: string): ModelRow => `task:${task}`

/** The words under a task: what it does, where it came from and, for an automatic one that builds on another, where it lands now. */
export function taskNotes(task: TaskModel): readonly string[] {
  const { route, plugin, follows } = task
  if (route.on === 'endpoint') return [route.model === '' ? `Uses its own model at ${route.address}. Change it on the Hermes machine.` : `Uses ${route.model} at ${route.address}. Change it on the Hermes machine.`]
  return [
    ...(plugin === null ? [] : [`From the ${plugin} plugin.`]),
    ...(route.on === 'auto' && follows?.now ? [`Now uses ${follows.now.id === '' ? `${follows.now.provider ?? 'its provider'} default` : follows.now.id}.`] : [])
  ]
}

export const noneWords = (task: TaskModel): string => (task.follows === null ? 'Automatic' : `Follow ${task.follows.label}`)

/** Hermes's reset also drops a task's own address (web_server_config.py:784-797), so the dialog says so when one has one. */
export const resetDetail = (bot: string, tasks: readonly TaskModel[]): string =>
  `Each one will use ${bot}’s default model again, and a plugin’s task will follow the task it builds on.${tasks.some(task => task.route.on === 'endpoint') ? ' A task with its own address loses it, and you’d set it again on the Hermes machine.' : ''}`
