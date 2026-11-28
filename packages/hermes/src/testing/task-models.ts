/**
 * A fake Hermes's side-task models: `GET /api/model/auxiliary` and `POST /api/model/set` of scope auxiliary
 * (hermes_cli/web_routers/models.py:242-451). Each profile keeps a copy of the header's rows, made on first touch as its config is,
 * so a pick for one bot leaves another's alone.
 */
import { SET_MODEL_PATH, TASK_MODELS_PATH } from '../domain/task-models'
import type { HttpAnswer } from '../wire/link'

type Obj = { [key: string]: unknown }
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)

/** One row of `GET /api/model/auxiliary` as Hermes sends it. */
export interface AuxRow {
  readonly task: string
  readonly [field: string]: unknown
}

/** The header's `taskModels`. `costly`: model ids Hermes asks a second yes for. */
export interface TaskModelsHeader {
  readonly tasks: readonly AuxRow[]
  readonly main?: { readonly provider: string; readonly model: string }
  readonly costly?: readonly string[]
}

export function taskModelsProblem(value: unknown): string | null {
  const ok = isObject(value) && Object.keys(value).every(key => ['tasks', 'main', 'costly'].includes(key))
    && Array.isArray(value.tasks) && value.tasks.every(row => isObject(row) && typeof row.task === 'string' && row.task !== '')
    && (value.main === undefined || (isObject(value.main) && typeof value.main.provider === 'string' && typeof value.main.model === 'string'))
    && (value.costly === undefined || (Array.isArray(value.costly) && value.costly.every(id => typeof id === 'string')))
  return ok ? null : '"taskModels" must be { tasks, main?, costly? }: the rows GET /api/model/auxiliary sends, each with a "task", the main { provider, model }, and the model ids that ask for a second yes'
}

const NOT_FOUND: HttpAnswer = { status: 404, body: { detail: 'Not Found' } }
const BLANK = { provider: '', model: '', base_url: '' }

export class TaskModelBook {
  private readonly held = new Map<string | null, Obj[]>()

  constructor(readonly header: TaskModelsHeader) {}

  rows(profile: string | null): Obj[] {
    if (!this.held.has(profile)) this.held.set(profile, this.header.tasks.map(row => structuredClone(row) as Obj))
    return this.held.get(profile) as Obj[]
  }

  /** An inheriting row that goes back to auto resolves to its base again, and one pinned to a model resolves to nothing of its own. */
  private settle(rows: Obj[]): void {
    for (const row of rows) {
      if (typeof row.inherit_from !== 'string' || row.inherit_from === '') continue
      const base = rows.find(each => each.task === row.inherit_from)
      row.effective = row.provider === 'auto' || row.provider === ''
        ? { provider: base?.provider === 'auto' ? '' : base?.provider ?? '', model: base?.model ?? '', base_url: base?.base_url ?? '' }
        : { ...BLANK }
    }
  }

  reset(profile: string | null): void {
    const rows = this.rows(profile)
    for (const row of rows) Object.assign(row, { provider: 'auto', model: '', base_url: '' })
    this.settle(rows)
  }

  assign(profile: string | null, task: string, provider: string, model: string): boolean {
    const rows = this.rows(profile)
    const row = rows.find(each => each.task === task)
    if (row === undefined) return false
    if (row.provider !== provider) row.base_url = ''
    Object.assign(row, { provider, model })
    this.settle(rows)
    return true
  }
}

/** The two routes. null: another path. A null book is a Hermes without them. */
export function taskModelsCall(book: TaskModelBook | null, ask: { readonly method: string; readonly path: string; readonly profile: string | null; readonly json?: unknown }): HttpAnswer | null {
  const { pathname } = new URL(ask.path, 'http://fake')
  if (pathname !== TASK_MODELS_PATH && pathname !== SET_MODEL_PATH) return null
  if (book === null) return NOT_FOUND
  if (pathname === TASK_MODELS_PATH) {
    if (ask.method !== 'GET') return { status: 405, body: { detail: 'Method Not Allowed' } }
    const rows = book.rows(ask.profile)
    return { status: 200, body: { tasks: structuredClone(rows), main: book.header.main ?? { provider: '', model: '' } } }
  }
  if (ask.method !== 'POST') return { status: 405, body: { detail: 'Method Not Allowed' } }
  const json = isObject(ask.json) ? ask.json : {}
  if (json.scope !== 'auxiliary') return { status: 400, body: { detail: 'unsupported scope' } }
  const task = typeof json.task === 'string' ? json.task : ''
  const provider = typeof json.provider === 'string' ? json.provider : 'auto'
  const model = typeof json.model === 'string' ? json.model : ''
  if (task === '__reset__') {
    book.reset(ask.profile)
    return { status: 200, body: { ok: true, scope: 'auxiliary', tasks: book.rows(ask.profile), provider: 'auto', model: '' } }
  }
  if (!book.rows(ask.profile).some(row => row.task === task)) return { status: 400, body: { detail: `unknown auxiliary task: ${task}` } }
  if ((book.header.costly ?? []).includes(model) && json.confirm_expensive_model !== true) {
    return { status: 200, body: { ok: false, confirm_required: true, confirm_message: `${model} costs more per message.` } }
  }
  book.assign(ask.profile, task, provider, model)
  return { status: 200, body: { ok: true, scope: 'auxiliary', tasks: book.rows(ask.profile), provider, model } }
}
