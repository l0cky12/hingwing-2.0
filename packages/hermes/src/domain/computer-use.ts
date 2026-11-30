import { toolsetPath } from './toolsets'

export const COMPUTER_USE = 'computer_use'

/** The setup Hermes runs for `computer_use` (hermes_cli/tools_config.py:355-366). */
export const CUA_DRIVER = 'cua_driver'

/** Hermes's dashboard routes (hermes_cli/web_routers/tools.py:622-703, actions.py:419). The setup's log is the one action `tools-post-setup`, whichever toolset started it. */
export const COMPUTER_USE_STATUS_PATH = '/api/tools/computer-use/status'
export const toolsetSetupPath = (toolset: string): string => `${toolsetPath(toolset)}/post-setup`
export const SETUP_PROGRESS_PATH = '/api/actions/tools-post-setup/status?lines=300'

/** One probe of `cua-driver doctor`. `status` is `ok` for a pass and anything else (`warn`, `fail`) for a probe that needs a look. */
export interface DoctorCheck {
  readonly label: string
  readonly status: string
  readonly message: string
}

/** What `GET /api/tools/computer-use/status` says of computer use on a bot's Hermes. */
export type ComputerUseStatus =
  | { readonly at: 'unsupported'; readonly platform: string }
  | { readonly at: 'missing' }
  | {
    readonly at: 'installed'
    readonly version: string | null
    /** Hermes's one readiness signal: both permission grants on a Mac, else the driver's own health. null: it could not tell. */
    readonly ready: boolean | null
    /** The doctor's probes that did not pass, in Hermes's order. A Hermes that answers `ready` may still list some. */
    readonly attention: readonly DoctorCheck[]
    readonly error: string | null
    readonly canGrant: boolean
  }

/** One reading of the setup's log (`get_action_status`, actions.py:419-480). `exitCode` is null while it runs and for an action that never ran. */
export interface SetupRun {
  readonly running: boolean
  readonly exitCode: number | null
  readonly lines: readonly string[]
}

type Obj = Readonly<Record<string, unknown>>
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)
const words = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

/** `computer_use_status` (tools/computer_use/permissions.py:85-119). null: no such reply. */
export function parseComputerUseStatus(body: unknown): ComputerUseStatus | null {
  if (!isObject(body) || typeof body.installed !== 'boolean' || typeof body.platform_supported !== 'boolean') return null
  if (!body.platform_supported) return { at: 'unsupported', platform: words(body.platform) ?? 'this system' }
  if (!body.installed) return { at: 'missing' }
  const attention = (Array.isArray(body.checks) ? body.checks : []).filter(isObject).flatMap(check => {
    const label = words(check.label)
    const status = words(check.status) ?? ''
    return label === null || status === 'ok' ? [] : [{ label, status, message: words(check.message) ?? '' }]
  })
  return {
    at: 'installed', version: words(body.version), ready: typeof body.ready === 'boolean' ? body.ready : null, attention,
    error: words(body.error), canGrant: body.can_grant === true
  }
}

export function computerUseLine(status: ComputerUseStatus): string {
  if (status.at === 'unsupported') return `Computer use can't run on this Hermes's system (${status.platform}).`
  if (status.at === 'missing') return "cua-driver isn't installed on this Hermes, so the bot can't use its computer yet."
  const version = status.version === null ? '' : ` · ${status.version}`
  if (status.ready === true) return `Ready${version}`
  if (status.ready === false) return `Not ready${version}`
  return `Highwing can't tell if it is ready${version}`
}

/** What a Mac still needs when Hermes says not ready and the doctor lists no failing probe. Null when the probes already say why. */
export function computerUseHint(status: ComputerUseStatus): string | null {
  if (status.at !== 'installed' || status.ready !== false || status.attention.length > 0 || status.error !== null) return null
  return status.canGrant ? 'Accessibility and Screen Recording are not granted yet. Grant them from the Hermes app on that Mac.' : null
}

const ESCAPES = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

/** Hermes appends each run to one log and opens it with this line (web_server_gateway.py:507). */
const RUN_MARKER = /^=== \S+ started .* ===$/

/**
 * The reply of `GET /api/actions/tools-post-setup/status`: the lines of the newest run only, with terminal escapes and indents dropped and
 * blank lines gone. null: no such reply.
 */
export function parseSetupRun(body: unknown): SetupRun | null {
  if (!isObject(body) || typeof body.running !== 'boolean') return null
  const all = (Array.isArray(body.lines) ? body.lines : []).flatMap(line => (typeof line === 'string' ? line.replace(ESCAPES, '').trim() : '')).filter(line => line !== '')
  const lines = all.slice(all.findLastIndex(line => RUN_MARKER.test(line)) + 1)
  return { running: body.running, exitCode: typeof body.exit_code === 'number' ? body.exit_code : null, lines }
}

export const setupSucceeded = (run: SetupRun): boolean => !run.running && run.exitCode === 0

/** Whether `POST .../post-setup` (tools.py:622-643) started the run: `{ ok: true, pid, name, key }`. */
export const parseSetupStarted = (body: unknown): boolean => isObject(body) && body.ok === true
