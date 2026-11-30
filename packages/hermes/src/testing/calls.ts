import { COMPUTER_USE } from '../domain/computer-use'
import { TOOLSETS_PATH, toolsetPath } from '../domain/toolsets'
import { profiled, type CallHermes, type HermesAsk, type HttpAnswer } from '../wire/link'
import { ComputerUseBook, type ComputerUseHeader } from './computer-use'
import { cronRestCall } from './cron-rest'
import type { CronScript, MemoryScript } from './fixture'
import { kanbanCall, MISSING, type Kanban } from './kanban'
import { memoryReads } from './memory-book'
import { profileRestCall, type DeleteBots, type ProfileRegistry } from './profile-rest'
import { configCall, type RuleBook } from './rules'
import { TaskModelBook, taskModelsCall, type TaskModelsHeader } from './task-models'
import type { ToolsetRow } from './toolset-rows'

/** A `call` for a Hermes whose HTTP API nothing opens: every request gets no answer. */
export const noCall: CallHermes = async () => {
  throw new Error('This test gave the Hermes no HTTP route.')
}

const RUNS_PATH = /^\/api\/cron\/jobs\/([^/?]+)\/runs(?:\?|$)/

/** The job a `/api/cron/jobs/<id>/runs` path names, or null for any other path. */
function runsJobOf(path: string): string | null {
  const named = RUNS_PATH.exec(path)?.[1]
  try {
    return named === undefined ? null : decodeURIComponent(named)
  } catch {
    return null
  }
}

/** Hermes keeps one config.yaml, so a fixture that scripts both the memory caps and the command rules answers `/api/config` with both. */
function oneConfig(rules: HttpAnswer | null, memory: HttpAnswer | null): HttpAnswer | null {
  const held = [rules, memory].filter(answer => answer?.status === 200) as HttpAnswer[]
  if (held.length === 0) return rules ?? memory
  return { status: 200, body: Object.assign({}, ...held.map(answer => answer.body)) }
}

export interface FixtureRoutes {
  readonly kanban?: Kanban | undefined
  readonly cron?: CronScript | undefined
  readonly memory?: MemoryScript | undefined
  readonly toolsets?: readonly ToolsetRow[] | undefined
  readonly taskModels?: TaskModelsHeader | undefined
  readonly computerUse?: ComputerUseHeader | undefined
  readonly deleteBots?: DeleteBots['answer'] | undefined
  readonly deleteBotsMs?: number | undefined
  /** The scripted gateway's profiles (`scriptedDialer(...).registry`). Absent: the profile routes are missing, whatever `deleteBots` says. */
  readonly registry?: ProfileRegistry | undefined
}

/**
 * `/api/tools/toolsets` and its `PUT` per toolset (hermes_cli/web_routers/tools.py:224-336). Each bot keeps a copy of the header's rows,
 * made on first touch as a profile's own config is, so a switch on one bot leaves another's alone. null: another path.
 */
function toolsetCalls(toolsets: readonly ToolsetRow[] | undefined, computerUse: ComputerUseBook | null): (ask: HermesAsk) => HttpAnswer | null {
  const held = new Map<string | null, ToolsetRow[]>()
  const rowsOf = (profile: string | null) => {
    if (!held.has(profile)) held.set(profile, (toolsets ?? []).map(row => ({ ...row })))
    return held.get(profile) as ToolsetRow[]
  }
  return ask => {
    if (ask.method === 'GET' && ask.path === TOOLSETS_PATH) return toolsets === undefined ? MISSING : { status: 200, body: rowsOf(ask.profile) }
    if (!ask.path.startsWith(`${TOOLSETS_PATH}/`)) return null
    if (toolsets === undefined || ask.method !== 'PUT') return MISSING
    const row = rowsOf(ask.profile).find(each => toolsetPath(each.name) === ask.path)
    if (row === undefined) return { status: 400, body: { detail: `Unknown toolset: ${decodeURIComponent(ask.path.slice(TOOLSETS_PATH.length + 1))}` } }
    const enabled = ask.json?.enabled === true
    Object.assign(row, { enabled })
    const started = enabled && row.name === COMPUTER_USE ? computerUse?.enable() ?? null : null
    return { status: 200, body: { ok: true, name: row.name, platform: row.platform ?? 'cli', enabled, post_setup_started: started } }
  }
}

/**
 * The HTTP calls a fixture run answers, as the app makes them: the kanban plugin's routes from the header's `kanban`, a
 * routine's runs, and the answers to run it now or change its schedule, from its `cron`, the Memory tab's reads from its `memory`, each bot's toolsets from its `toolsets`, its side-task models from `taskModels`, and
 * `/api/config` from the command rules the gateway holds, and the profile list and a bot's delete from its `deleteBots`. Any other path is a 404, as it is on a Hermes without that route.
 * `onCalled` hears every request as the frame a gateway call would make, with the bot as `profile`.
 */
export function fixtureCall({ kanban, cron, memory, toolsets, taskModels, computerUse, deleteBots, deleteBotsMs, registry }: FixtureRoutes, rules: RuleBook | null, onCalled: (frame: unknown) => void = () => {}): CallHermes {
  const memoryRead = memoryReads(memory)
  const computerUseBook = computerUse === undefined ? null : new ComputerUseBook(computerUse)
  const toolsetCall = toolsetCalls(toolsets, computerUseBook)
  const taskBook = taskModels === undefined ? null : new TaskModelBook(taskModels)
  return async ask => {
    onCalled({ jsonrpc: '2.0', method: `${ask.method} ${ask.path}`, params: { profile: ask.profile, ...(ask.method === 'GET' ? {} : ask.json) } })
    const computerUseAnswer = computerUseBook?.call(ask) ?? null
    if (computerUseAnswer !== null) return computerUseAnswer
    const toolsetAnswer = toolsetCall(ask)
    if (toolsetAnswer !== null) return toolsetAnswer
    const taskAnswer = taskModelsCall(taskBook, ask)
    if (taskAnswer !== null) return taskAnswer
    const profileAnswer = await profileRestCall(ask, deleteBots === undefined ? undefined : { answer: deleteBots, ms: deleteBotsMs ?? 0 }, registry)
    if (profileAnswer !== null) return profileAnswer
    const kanbanAnswer = kanbanCall(kanban, ask)
    if (kanbanAnswer !== null) return kanbanAnswer
    const written = await cronRestCall(ask, cron)
    if (written !== null) return written
    // The memory and runs routes read the profile from the query, where a GET carries it.
    const { path } = profiled(ask)
    const remembered = ask.method === 'GET' ? memoryRead(path) : null
    const config = oneConfig(configCall(rules, ask), remembered)
    if (config !== null) return config
    const job = ask.method === 'GET' ? runsJobOf(path) : null
    const history = cron?.history
    return job !== null && history !== undefined && Object.hasOwn(history, job) ? { status: 200, body: history[job] } : MISSING
  }
}
