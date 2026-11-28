import type { Backup, BotModelSettings, ModelOption, TaskModel } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { FIRST_MODELS, modelsSectionOf, nextModels, resetDetail, taskSectionOf, type ModelsState } from '../src/renderer/setup/models-view'

vi.mock('../src/renderer/store', () => ({ Epoch: {}, run: async () => ({ ok: true, value: undefined }), useTopic: () => undefined }))

const { ModelRows, SideTasks } = await import('../src/renderer/setup/Models')

const option = (id: string, provider: string, providerName: string): ModelOption => ({ id: id as ModelOption['id'], provider, providerName })
const FAST = option('fast-small', 'acme', 'Acme')
const CAREFUL = option('careful-large', 'acme', 'Acme')
const LOCAL = option('local-7b', 'local', 'Local')
const OPTIONS = [FAST, CAREFUL, LOCAL]

const settings = (backup: Backup, main: ModelOption | null = FAST): BotModelSettings => ({ options: OPTIONS, main, backup })
const page = (read: BotModelSettings, state: Partial<ModelsState> = {}) =>
  renderToStaticMarkup(<ModelRows settings={read} state={{ ...FIRST_MODELS, ...state }} onPickMain={() => {}} onPickBackup={() => {}} onKeep={() => {}} />)
const selects = (html: string) => Array.from(html.matchAll(/<select[^>]*>([\s\S]*?)<\/select>/g), ([, inner]) =>
  Array.from((inner as string).matchAll(/<option[^>]*>([^<]*)<\/option>/g), ([whole, label]) => `${label}${/selected=""/.test(whole) ? ' *' : ''}`))

describe('the Models rows', () => {
  it("checks the bot's default and its backup, grouped by provider, with No backup first and the default left out of the backups", () => {
    const html = page(settings({ state: 'set', model: LOCAL, more: 0 }))
    expect(selects(html)).toEqual([['fast-small *', 'careful-large', 'local-7b'], ['No backup', 'careful-large', 'local-7b *']])
    expect(html).toContain('<optgroup label="Acme">')
  })

  it('checks No backup for a bot with none', () => {
    expect(selects(page(settings({ state: 'none' })))[1]).toEqual(['No backup *', 'careful-large', 'local-7b'])
  })

  it('shows a model the list does not hold as itself', () => {
    expect(selects(page(settings({ state: 'set', model: { id: 'old-9' as ModelOption['id'], provider: 'gone' }, more: 0 })))[1]).toEqual(['No backup', 'old-9 *', 'careful-large', 'local-7b'])
  })

  it('says how many more backups Hermes holds, and that No backup removes them', () => {
    expect(page(settings({ state: 'set', model: CAREFUL, more: 1 }))).toContain('Hermes also has 1 more backup set outside Highwing. No backup removes them all.')
    expect(page(settings({ state: 'set', model: CAREFUL, more: 2 }))).toContain('Hermes also has 2 more backups set outside Highwing.')
    expect(page(settings({ state: 'set', model: CAREFUL, more: 0 }))).not.toContain('more backup')
  })

  it("shows Hermes's words in place of the backup list when it can't say the backup", () => {
    const html = page(settings({ state: 'unknown', words: "This Hermes can't change backup models from Highwing." }))
    expect(html).toContain('This Hermes can&#x27;t change backup models from Highwing.')
    expect(selects(html)).toHaveLength(1)
  })

  it('asks for the second yes under the default, with the model to keep', () => {
    const html = page(settings({ state: 'none' }), { confirm: { row: 'main', model: CAREFUL, message: 'careful-large costs more per message.' } })
    expect(html).toMatch(/role="alert"><p>careful-large costs more per message.<\/p><button[^>]*>Use careful-large anyway<\/button><button[^>]*>Keep fast-small<\/button>/)
  })

  it('turns both lists off while a save runs', () => {
    expect(page(settings({ state: 'none' }), { saving: 'backup' }).match(/<select[^>]*disabled/g)).toHaveLength(2)
  })
})

describe('the Models page state', () => {
  const read = nextModels(FIRST_MODELS, { on: 'read', outcome: { ok: true, value: settings({ state: 'none' }) } })

  it('drops the last bot\'s confirm and problem when another bot is picked', () => {
    const asked = nextModels(nextModels(read, { on: 'confirm', row: 'main', model: CAREFUL, message: 'Sure?' }), { on: 'failed', row: 'backup', words: 'No.' })
    expect(asked).toMatchObject({ confirm: { row: 'main', model: CAREFUL }, problem: { row: 'backup', words: 'No.' } })
    expect(nextModels(asked, { on: 'otherBot' })).toEqual(FIRST_MODELS)
  })

  it('clears a problem and a pending confirm when a new save starts, and keeps the read', () => {
    const failed = nextModels(nextModels(read, { on: 'confirm', row: 'main', model: CAREFUL, message: 'Sure?' }), { on: 'failed', row: 'main', words: 'No.' })
    expect(nextModels(failed, { on: 'saving', row: 'backup' })).toEqual({ ...read, saving: 'backup' })
  })

  it('says the bot has no models when Hermes lists none, and leaves an unsupported Hermes in its own words', () => {
    expect(modelsSectionOf('Research', { at: 'read', settings: { options: [], main: null, backup: { state: 'none' } } })).toEqual({ show: 'note', words: 'This Hermes lists no models for Research.' })
    expect(modelsSectionOf('Research', { at: 'refused', words: "This Hermes doesn't support that.", unsupported: true })).toEqual({ show: 'note', words: "This Hermes doesn't support that." })
    expect(modelsSectionOf('Research', { at: 'refused', words: 'Hermes refused: boom', unsupported: false })).toEqual({ show: 'failed', words: 'Hermes refused: boom' })
  })
})

const task = (key: string, rest: Partial<TaskModel> = {}): TaskModel => ({ task: key, label: key, hint: `${key} hint.`, plugin: null, route: { on: 'auto' }, follows: null, ...rest })
const TASKS: readonly TaskModel[] = [
  task('vision', { label: 'Vision', hint: 'Looks at images.' }),
  task('compression', { label: 'Compression', route: { on: 'model', model: { id: FAST.id, provider: 'acme' } } }),
  task('digest', { label: 'Digest', plugin: 'news-digest', follows: { label: 'Compression', now: { id: FAST.id, provider: 'acme' } } }),
  task('curator', { label: 'Curator', route: { on: 'endpoint', model: 'tiny', address: 'http://10.0.0.5:8080/v1' } })
]
const side = (read: ModelsState['tasks'], state: Partial<ModelsState> = {}) =>
  renderToStaticMarkup(<SideTasks bot="Research" options={OPTIONS} state={{ ...FIRST_MODELS, tasks: read, ...state }} onPick={() => {}} onReset={() => {}} onKeep={() => {}} onRetry={() => {}} />)
const listed = (tasks: readonly TaskModel[], state: Partial<ModelsState> = {}) => side({ at: 'read', tasks }, state)

describe('the side task rows', () => {
  it('gives every task its own row, in order, with the words it carries', () => {
    const html = listed(TASKS)
    const labels = Array.from(html.matchAll(/<p class="label"[^>]*>([^<]*)<\/p>/g), ([, label]) => label)
    expect(labels).toEqual(['Side tasks', 'Vision', 'Compression', 'Digest', 'Curator', 'Reset side tasks'])
    expect(html).toContain('Looks at images.')
    expect(html).toContain('From the news-digest plugin.')
  })

  it('offers Automatic for a built-in, Follow for a plugin task that builds on one, and checks what each uses', () => {
    expect(selects(listed(TASKS))).toEqual([
      ['Automatic *', 'fast-small', 'careful-large', 'local-7b'],
      ['Automatic', 'fast-small *', 'careful-large', 'local-7b'],
      ['Follow Compression *', 'fast-small', 'careful-large', 'local-7b']
    ])
  })

  it('says where an automatic plugin task lands now', () => {
    expect(listed(TASKS)).toContain('Now uses fast-small.')
    expect(listed([task('digest', { follows: { label: 'Compression', now: null } })])).not.toContain('Now uses')
  })

  it('shows a task on a custom endpoint with its address and no list', () => {
    const html = listed([TASKS[3] as TaskModel])
    expect(html).toContain('Uses tiny at http://10.0.0.5:8080/v1. Change it on the Hermes machine.')
    expect(selects(html)).toEqual([])
  })

  it('shows a pinned model the list does not hold as itself, and a provider default as such', () => {
    const odd = (id: string) => task('vision', { route: { on: 'model', model: { id: id as ModelOption['id'], provider: 'gone' } } })
    expect(selects(listed([odd('old-9')]))[0]?.[1]).toBe('old-9 *')
    expect(selects(listed([odd('')]))[0]?.[1]).toBe('gone default *')
  })

  it('turns every list off while a save runs', () => {
    expect(listed(TASKS, { saving: 'task:vision' }).match(/<select[^>]*disabled/g)).toHaveLength(3)
  })

  it('asks for the second yes under the task that was picked, and nowhere else', () => {
    const html = listed(TASKS, { confirm: { row: 'task:compression', model: CAREFUL, message: 'careful-large costs more per message.' } })
    expect(html.match(/costs more per message/g)).toHaveLength(1)
    expect(html).toMatch(/Compression<\/p>[\s\S]*?<\/select>[\s\S]*?role="alert"><p>careful-large costs more per message.<\/p><button[^>]*>Use careful-large anyway<\/button><button[^>]*>Keep fast-small<\/button>[\s\S]*Digest/)
  })

  it('shows a failure under the task it came from', () => {
    expect(listed(TASKS, { problem: { row: 'task:vision', words: 'No.' } })).toMatch(/Vision[\s\S]*role="alert">No\.<\/p>[\s\S]*Compression/)
  })

  it('leaves Reset all off while every task is automatic, or a save runs', () => {
    const button = (html: string) => /<button[^>]*>Reset all<\/button>/.exec(html)?.[0] ?? ''
    expect(button(listed([TASKS[0] as TaskModel, TASKS[2] as TaskModel]))).toContain('disabled')
    expect(button(listed(TASKS))).not.toContain('disabled')
    expect(button(listed(TASKS, { saving: 'reset' }))).toContain('disabled')
  })

  it('warns before Reset all that a task with its own address loses it, and only then', () => {
    expect(resetDetail('Research', TASKS)).toContain('A task with its own address loses it')
    expect(resetDetail('Research', TASKS.slice(0, 3))).toBe('Each one will use Research’s default model again, and a plugin’s task will follow the task it builds on.')
  })

  it('says a Hermes without the routes cannot, in its own words and with no task rows', () => {
    const html = side({ at: 'refused', words: "This Hermes can't set side-task models from Highwing. Update Hermes.", unsupported: true })
    expect(html).toContain('This Hermes can&#x27;t set side-task models from Highwing. Update Hermes.')
    expect(selects(html)).toEqual([])
    expect(html).not.toContain('Reset all')
  })

  it('offers another try when Hermes could not be reached, and says it is asking before it answers', () => {
    expect(side({ at: 'refused', words: 'Gone.', unsupported: false })).toMatch(/role="alert">Gone\.<\/p>.*Try again/)
    expect(side({ at: 'reading' })).toContain('Asking Hermes…')
  })
})

describe('the side task state', () => {
  const read = nextModels(FIRST_MODELS, { on: 'tasksRead', outcome: { ok: true, value: TASKS } })

  it('keeps the tasks beside the settings, and drops them with the bot', () => {
    expect(read.tasks).toEqual({ at: 'read', tasks: TASKS })
    expect(read.read).toEqual({ at: 'reading' })
    expect(nextModels(read, { on: 'otherBot' })).toEqual(FIRST_MODELS)
  })

  it('lands a costly pick on the row that made it', () => {
    expect(nextModels(read, { on: 'confirm', row: 'task:vision', model: CAREFUL, message: 'Sure?' }).confirm).toEqual({ row: 'task:vision', model: CAREFUL, message: 'Sure?' })
  })

  it('tells a refusal that is the Hermes\'s from one that is the line', () => {
    expect(taskSectionOf('Research', nextModels(FIRST_MODELS, { on: 'tasksRead', outcome: { ok: false, refusal: { kind: 'offline', message: 'Down.' } } }).tasks)).toEqual({ show: 'failed', words: 'Down.' })
    expect(taskSectionOf('Research', { at: 'read', tasks: [] })).toEqual({ show: 'note', words: 'This Hermes lists no side tasks for Research.' })
  })
})
