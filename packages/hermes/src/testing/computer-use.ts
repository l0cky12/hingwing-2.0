/**
 * A fake Hermes's computer use: `GET /api/tools/computer-use/status`, `POST /api/tools/toolsets/<name>/post-setup` and
 * `GET /api/actions/tools-post-setup/status` (hermes_cli/web_routers/tools.py:622-703, actions.py:419-480), plus the
 * install a switch starts on its own (tools.py:306-336).
 */
import { COMPUTER_USE, COMPUTER_USE_STATUS_PATH, CUA_DRIVER, SETUP_PROGRESS_PATH } from '../domain/computer-use'
import { toolsetPath } from '../domain/toolsets'
import type { HermesAsk, HttpAnswer } from '../wire/link'

type Obj = { [key: string]: unknown }
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'

/** What `cua-driver` installing does: the log it writes, how many reads of it find it still running, how it ends, and the status after. */
export interface SetupScript {
  readonly lines: readonly string[]
  readonly polls: number
  readonly exitCode: number
  readonly after?: Obj
}

/** The header's `computerUse`: the body `GET /api/tools/computer-use/status` answers, and the install that can fix it. Absent `setup`: nothing installs. */
export interface ComputerUseHeader {
  readonly status: Obj
  readonly setup?: SetupScript
}

export function computerUseProblem(value: unknown): string | null {
  const ok = isObject(value) && Object.keys(value).every(key => key === 'status' || key === 'setup')
    && isObject(value.status) && typeof value.status.installed === 'boolean' && typeof value.status.platform_supported === 'boolean'
    && (value.setup === undefined || (isObject(value.setup)
      && Array.isArray(value.setup.lines) && value.setup.lines.every(isText)
      && Number.isInteger(value.setup.polls) && (value.setup.polls as number) >= 0 && Number.isInteger(value.setup.exitCode)
      && (value.setup.after === undefined || isObject(value.setup.after))))
  return ok ? null : '"computerUse" must be { status, setup? }: the body GET /api/tools/computer-use/status sends, and { lines, polls, exitCode, after? } for the install that runs when it is asked for'
}

const NOT_FOUND: HttpAnswer = { status: 404, body: { detail: 'Not Found' } }
const ACTION = 'tools-post-setup'
const MARKER = `=== ${ACTION} started 2026-11-30T00:00:00 ===`

export class ComputerUseBook {
  private status: Obj
  private started = false
  private reads = 0
  private older: readonly string[] = []

  constructor(private readonly header: ComputerUseHeader) {
    this.status = header.status
  }

  private start(): void {
    if (this.started) this.older = [...this.older, MARKER, ...(this.header.setup?.lines ?? [])]
    this.started = true
    this.reads = 0
  }

  enable(): string | null {
    if (this.header.setup === undefined || this.status.installed !== false) return null
    this.start()
    return CUA_DRIVER
  }

  private progress(): HttpAnswer {
    const setup = this.header.setup
    if (!this.started || setup === undefined) return { status: 200, body: { name: ACTION, running: false, exit_code: null, pid: null, lines: [] } }
    const running = this.reads < setup.polls
    const shown = running ? Math.ceil((setup.lines.length * (this.reads + 1)) / (setup.polls + 1)) : setup.lines.length
    this.reads += 1
    if (!running && setup.exitCode === 0 && setup.after !== undefined) this.status = setup.after
    return { status: 200, body: { name: ACTION, running, exit_code: running ? null : setup.exitCode, pid: 4242, lines: [...this.older, MARKER, ...setup.lines.slice(0, shown)] } }
  }

  call(ask: HermesAsk): HttpAnswer | null {
    if (ask.method === 'GET' && ask.path === COMPUTER_USE_STATUS_PATH) return { status: 200, body: this.status }
    if (ask.method === 'GET' && ask.path === SETUP_PROGRESS_PATH) return this.progress()
    if (ask.path !== `${toolsetPath(COMPUTER_USE)}/post-setup` || ask.method !== 'POST') return null
    if (ask.json?.key !== CUA_DRIVER) return { status: 400, body: { detail: `Unknown post-setup key: ${String(ask.json?.key)}` } }
    if (this.header.setup === undefined) return NOT_FOUND
    this.start()
    return { status: 200, body: { ok: true, pid: 4242, name: ACTION, key: CUA_DRIVER } }
  }
}
