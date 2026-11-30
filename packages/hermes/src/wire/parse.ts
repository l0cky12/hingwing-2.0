/**
 * The only place gateway shapes become domain shapes. Everything past these functions trusts its types.
 * Pure. Never throws on bad input: a frame it cannot use is still classified, and the hub counts it.
 */
import { betterAccount, standingOf, standingOfTarget, type AppAccount, type AppSignIn, type AppsBoard } from '../domain/apps'
import { canonicalBotId, GENERATED_MAX_BYTES, isPetSlug, PICTURE_MAX_BYTES, pictureDataUrlOf, type BotCreated, type BotDetails, type BotFacts, type BotId, type PetChoice } from '../domain/bots'
import type { CheckpointDiff, Checkpoints, ContextBreakdown, ModelConfirm, ModelMenu, Outcome as CommandOutcome, Restored } from '../domain/command'
import { isGroupId, type Answering, type GroupEvent, type GroupFacts, type GroupId, type GroupMember, type GroupSupport, type MemberId } from '../domain/groups'
import type { PaneAsk } from '../domain/pane'
import type { Admission } from '../domain/queue'
import type { CardRequest, HelperUpdate, HistoryPage, PickOutcome, Replay, Said as SaidTuning, ServerRequest, SessionEvent, ShownNotice, Snapshot, StampedEvent, Stamp } from '../domain/reduce'
import type { CloseWhy } from '../domain/requests'
import { APPROVAL_MODES, EFFORTS, type ApprovalMode } from '../domain/session'
import type {
  AdmissionId, Answer, Ask, BackgroundProcess, Began, BusyMode, CheckpointId, ConnectTarget, FileDiff, Generation, Goal, GoalPart, GoalVerdict, GoalWait, Heartbeat, HelperEnd,
  HelperId, InputId, Item, Json, Loop, ModelId, ModelOption, ModelRef, Outcome, PlanEntry, ProcessId, PromptId, Question, Reaction, RequestId, SessionControl, SessionId,
  SessionUsage, SettledTurn, SideId, SidebarRow, SideTask, StatusAbout, ToolId, ToolResult, TurnId
} from '../domain/session'
import type { Job, JobId } from '../domain/jobs'
import type { PathMatch } from '../domain/path'
import { MANAGER_NAMES, MANAGERS, type BotManagers, type ManagerName, type ManagerState } from '../domain/passwords'
import type { RelayState } from '../domain/relay'
import type { Lease, ScreenFacts, ScreenSetup } from '../domain/screen'
import type { Plugin, PluginInstalled } from '../domain/plugins'
import type { ServerState, Tested, ToolServer } from '../domain/tool-servers'
import type { Toolset } from '../domain/toolsets'
import type { Routine, RoutineAction, RoutineId } from '../domain/routines'
import { OWN_COMMANDS, type SlashCatalog, type SlashEntry } from '../domain/slash'
import type { Said, TreeRow } from '../domain/versions'
import type { FolderChats, Project, ProjectChat, ProjectId } from '../domain/projects'
import type {
  AgentPrintPayload, CanonicalBotDeliverResult, CanonicalConfigGetResult, CanonicalCorrectionResult, CanonicalEventsResult, CanonicalListResult, CanonicalPendingAdmission,
  CanonicalPendingPrompt, CanonicalProfilesResult, CanonicalReplayEvent, CanonicalSessionListRow, CanonicalSnapshot, ClarifyQuestion, ClarifyRequestParams,
  CliExecResult, CommandDispatchResult, CommandsCatalogResult, CronJobRow, CronManageResult, LearningDetailResult, GroupsCapabilitiesResult, GroupsChangedPayload, GroupsCreateResult, GroupsListResult, GroupsLogResult, GroupsStateResult, Room, RoomEvent, RoomMember, RoomMemberActivity, CompletionItem, CompletionItemsResult, ConnectionDisplay, ConnectionOperationTarget, ConnectionRequestPayload,
  ConnectionTargetEnvField, ConnectionUpdatePayload, ContextCategory, DisplayInstallDonePayload, DisplayInstallLogPayload, DisplayInstallSudoParams, DisplayLease, DisplayLeasePayload, DisplayLeaseResult, DisplayObserveResult, DisplayStatus, DisplayThumbnailResult, ErrorPayload, ErrorSurface, GoalSnapshot, HeartbeatSnapshot, ImageGenerateResult, LoopSnapshot,
  McpRuntimeStatus, McpServersListResult, McpServersStatusResult, McpServersTestResult, MessageCompletePayload, MessageDeltaPayload, MessageInterimPayload, MessageReaction, MessageStartPayload, MoaAggregatingPayload, MoaPhasePayload,
  MoaProgressPayload, MoaReferencePayload, ModelOptionProvider, ModelOptionsResult, NotificationClearPayload, NotificationShowPayload, PersistedTurn, PetGalleryResult, PetGenerateResult, PetThumbResult,
  PreviewClosePayload, PreviewOpenPayload, ProcessEntry, ProcessListResult, ProfilesConfigureResult, ProfilesCreateResult, ProfilesDescribeResult,
  PluginsManageResult, ProfilesGetAssetResult, ProjectsTreeResult, ProjectTreeLane, ProjectTreeNode, ProjectTreeRepo, ProjectTreeSession, ProjectsProjectSessionsResult, RequestCancelPayload, RollbackCheckpoint,
  RollbackDiffResult, RollbackListResult, RollbackRestoreResult, SecretRequestParams, SessionContextBreakdownResult, SessionControlDispatch,
  SessionControlSnapshot, SessionLiveInfo, SessionMutateResult, SessionStats, SessionTitlePayload, SessionUsagePayload, SideAgentCompletePayload,
  StatusUpdatePayload, StoredTranscriptResult, StoredTranscriptRow, StreamDeltaPayload, ToolsetsListResult,
  SubagentEventPayload, SudoRequestParams, TodoUpdatedPayload, ToolCompletePayload, ToolGeneratingPayload, ToolProgressPayload, ToolStartPayload, Usage,
  VaultCodeRequestParams, VaultListResult, VaultSaveLoginRequestParams, VaultSourcesResult, VaultUnlockRequestParams
} from './contract.generated'

export type ParsedEvent =
  /** One shown frame of a session's stream: a session id, a seq and a replay epoch on the envelope, and a payload we use. */
  | { readonly scope: 'session'; readonly sessionId: SessionId; readonly type: string; readonly stamp: Stamp; readonly event: SessionEvent }
  /**
   * A frame of a session's stream with nothing to show: a type we leave out for now, or a payload we
   * could not use. It still reaches the session, so the cursor moves and the frame is not mistaken for
   * a hole.
   */
  | { readonly scope: 'session'; readonly sessionId: SessionId; readonly type: string; readonly stamp: Stamp; readonly event: null; readonly skipped: 'unshown' | 'invalid' }
  /** A frame of a session's stream that asks something of the window, not of the chat. It moves the cursor as an unshown frame does. */
  | { readonly scope: 'session'; readonly sessionId: SessionId; readonly type: string; readonly stamp: Stamp; readonly event: null; readonly skipped: 'window'; readonly ask: PaneAsk }
  /**
   * `session.replay_gap`. Its own kind because its `latest_seq` and `replay_epoch` sit in the
   * payload, not on the envelope (gateway/session_events.py:93-100), so it cannot pass a seq gate.
   */
  | { readonly scope: 'gap'; readonly sessionId: SessionId }
  /**
   * `sessions.changed`: the sidebar should refetch. `cron.changed`: a cron store's jobs file moved, by an edit or a scheduler
   * tick (tui_gateway/change_watcher.py:460), so the scheduled jobs and the routines should. It names no job.
   */
  | { readonly scope: 'app'; readonly event: 'sessions.changed' | 'cron.changed' }
  /**
   * `groups.changed`: these groups' logs or who is answering in them moved. `all`: the payload names no rooms, which is
   * Hermes saying anything may have moved (tui_gateway/change_watcher.py:434-441).
   */
  | { readonly scope: 'groups'; readonly rooms: readonly GroupId[] | 'all' }
  /** `skills.changed`: a skill root or the disabled set changed, so the library and the `/` list are stale. */
  | { readonly scope: 'skills' }
  /**
   * `display.status` (a profile's screen started or stopped) and `display.lease` (control changed hands), sent to every
   * client with the profile's home as `key` (tui_gateway/methods_display.py:41-46, methods_display_watch.py:96-102).
   * `running` and `setup` null: the frame does not say.
   */
  | { readonly scope: 'display'; readonly key: string; readonly running: boolean | null; readonly setup: ScreenSetup | null; readonly lease: Lease }
  /**
   * `display.install.log` (one line of the package manager's output) and `display.install.done` (how it ended, with the screen
   * as it is now), sent to every client for the install of the profile whose home is `key` (tui_gateway/methods_display.py:213-228).
   */
  | { readonly scope: 'install'; readonly key: string; readonly step: { readonly line: string } | { readonly code: number; readonly facts: ScreenFacts } }
  /**
   * A session event with no session id, or a frame with no stream position.
   * Never guessed into a session, because one socket serves many of them. Counted as `unrouted`.
   */
  | { readonly scope: 'unrouted'; readonly type: string; readonly why: string }

/** `gateway/session_pending_controls.py:71,93`: the prompt's own generation rides along. */
interface PromptSettledPayload { prompt_id: string; execution_generation: number | null }
/** `tui_gateway/session_lifecycle.py:636-643`, the TUI gateway's broadcast. The canonical gateway settles a dropped prompt with `*.settled`. */
interface ApprovalCancelledPayload { request_ids: string[] }
/** `gateway/session_authority.py:489-495`: the queue and the revision, on every pending-row change. */
type CanonicalSessionInfo = SessionLiveInfo & { pending?: CanonicalPendingAdmission[]; revision?: number }
/** `gateway/run_turn_progress.py:118` adds the executor's verdict to the contract's payload. */
type CanonicalToolComplete = ToolCompletePayload & { is_error?: boolean }
/** `gateway/session_settlement_recovery.py:40-49`, and a cancelled queued row's `{text, content, admission_id, outcome}` (`gateway/session_authority.py:890`). */
type CanonicalComplete = MessageCompletePayload & { outcome?: string; content?: unknown }

type Obj = { readonly [key: string]: unknown }

const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)

class Unusable extends Error {}

function usable<T>(parse: () => T): T | null {
  try {
    return parse()
  } catch (error) {
    if (error instanceof Unusable) return null
    throw error
  }
}

function fields<P>(value: unknown) {
  if (!isObject(value)) throw new Unusable()
  type Key = keyof P & string
  const optional = <T>(key: Key, is: (raw: unknown) => raw is T): T | null => {
    const raw = value[key]
    if (raw === undefined || raw === null) return null
    if (!is(raw)) throw new Unusable()
    return raw
  }
  const required = <T>(key: Key, is: (raw: unknown) => raw is T): T => {
    const raw = optional(key, is)
    if (raw === null) throw new Unusable()
    return raw
  }
  return {
    raw: (key: Key): unknown => value[key],
    str: (key: Key) => required(key, isString),
    optStr: (key: Key) => optional(key, isString),
    int: (key: Key) => required(key, isCount),
    optInt: (key: Key) => optional(key, isCount),
    optNum: (key: Key) => optional(key, isFiniteNumber),
    optBool: (key: Key) => optional(key, isBoolean),
    strs: (key: Key) => required(key, isStrings),
    ints: (key: Key) => required(key, isCounts),
    optList: (key: Key) => optional(key, Array.isArray),
    optObj: (key: Key) => optional(key, isObject)
  }
}

const isString = (raw: unknown): raw is string => typeof raw === 'string'
const isBoolean = (raw: unknown): raw is boolean => typeof raw === 'boolean'
const isFiniteNumber = (raw: unknown): raw is number => typeof raw === 'number' && Number.isFinite(raw)
const isCount = (raw: unknown): raw is number => Number.isSafeInteger(raw) && (raw as number) >= 0
const isStrings = (raw: unknown): raw is string[] => Array.isArray(raw) && raw.every(isString)
const isCounts = (raw: unknown): raw is number[] => Array.isArray(raw) && raw.every(isCount)

function isJson(value: unknown): value is Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJson)
  return isObject(value) && Object.values(value).every(isJson)
}
const isJsonObject = (raw: unknown): raw is { readonly [key: string]: Json } => isObject(raw) && isJson(raw)

const ANSI = new RegExp(String.raw`\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]`, 'g')
const stripAnsi = (text: string) => text.replace(ANSI, '')

const RESULT_CAP = 256 * 1024

function clip(raw: string): { readonly text: string; readonly clipped: number } {
  const text = stripAnsi(raw)
  return text.length <= RESULT_CAP ? { text, clipped: 0 } : { text: text.slice(0, RESULT_CAP), clipped: text.length - RESULT_CAP }
}

const COMPLETE: Outcome = { kind: 'complete' }
const STOPPED: Outcome = { kind: 'stopped' }
const LOST: Outcome = { kind: 'lost' }
const NO_RESULT: ToolResult = { kind: 'none' }

/** An approval or clarify prompt. Event payloads and snapshot entries are the same dict (`gateway/session_pending_controls.py:18-51,74`). */
function promptOf(value: unknown): { readonly id: PromptId; readonly generation: Generation; readonly ask: Ask; readonly timeoutS: number | null } {
  const p = fields<CanonicalPendingPrompt>(value)
  const id = p.str('prompt_id') as PromptId
  const generation = p.int('execution_generation') as Generation
  const seconds = p.optNum('timeout_s')
  const timeoutS = seconds !== null && seconds > 0 ? seconds : null
  switch (p.str('kind')) {
    case 'approval':
      return { id, generation, timeoutS, ask: { kind: 'approval', command: p.str('command'), reason: p.optStr('description') || null, choices: p.strs('choices') } }
    case 'clarify':
      return { id, generation, timeoutS, ask: { kind: 'clarify', question: p.str('question'), choices: p.strs('choices'), multi: p.optBool('multi_select') ?? false } }
    default:
      throw new Unusable()
  }
}

/** `controls` names what Hermes serves for a queued row. An older Hermes lists none (gateway/session_queued_controls.py:49-59). */
const CONTROLS: { readonly [control: string]: 'sendNow' | 'edit' } = { steer: 'sendNow', replace: 'edit' }

function admissionOf(value: unknown): Admission {
  const row = fields<CanonicalPendingAdmission>(value)
  const state = ((): Admission['state'] => {
    switch (row.str('status')) {
      case 'queued':
        return { s: 'queued', can: (row.optList('controls') ?? []).flatMap(control => (isString(control) ? CONTROLS[control] ?? [] : [])) }
      // A row handed to the running turn reads `started` until that turn settles it (gateway/session_authority.py:461-465).
      case 'started':
        return { s: row.optBool('steering') === true ? 'steering' : 'started' }
      case 'unknown':
        return { s: 'lost', generation: row.int('execution_generation') as Generation }
      case 'terminal':
        return { s: 'terminal' }
      default:
        throw new Unusable()
    }
  })()
  return { admissionId: row.str('admission_id') as AdmissionId, inputId: row.str('input_id') as InputId, text: row.str('text'), state }
}

type Shown = (payload: Obj, envelope: Obj) => SessionEvent | null

function sideAnswer(payload: Obj, kind: SideTask['kind']): SessionEvent {
  const p = fields<SideAgentCompletePayload>(payload)
  const id = p.str('task_id')
  if (id === '') throw new Unusable()
  return { type: 'side.answered', id: id as SideId, kind, asked: p.optStr('question') || null, text: stripAnsi(p.str('text')) }
}

interface MetaFields {
  readonly title?: string | null
  readonly revision?: number | null
  readonly queue?: readonly Admission[] | null
  readonly model?: ModelRef | null
  readonly cwd?: string | null
  readonly tuning?: Partial<SaidTuning>
  readonly pick?: PickOutcome | null
  readonly generation?: number | null
  readonly cutBefore?: number | null
  readonly rewritten?: true
  readonly countsRestart?: true
}

function meta({ title, revision, queue, model, cwd, tuning, pick, generation, cutBefore, rewritten, countsRestart }: MetaFields): SessionEvent {
  return {
    type: 'meta',
    ...(title == null ? {} : { title }),
    ...(revision == null ? {} : { revision }),
    ...(queue == null ? {} : { queue }),
    ...(model == null ? {} : { model }),
    ...(cwd == null ? {} : { cwd }),
    ...(tuning === undefined || Object.keys(tuning).length === 0 ? {} : { tuning }),
    ...(pick == null ? {} : { pick }),
    ...(generation == null ? {} : { generation: generation as Generation }),
    ...(cutBefore == null ? {} : { cutBefore }),
    ...(rewritten === undefined ? {} : { rewritten }),
    ...(countsRestart === undefined ? {} : { countsRestart })
  }
}

type ModelReceiptFields = SessionMutateResult & {
  status?: string; model?: string; provider?: string; execution_generation?: number
  confirm?: string; confirm_message?: string; payload?: unknown; committed_model?: string; committed_provider?: string
  target_message?: unknown
}

/**
 * A model receipt on the stream (gateway/session_mutations.py:352, gateway/session_deferred_pick.py:126-148).
 * A held pick that needs a second yes names the committed model as `committed_model` and the pick in `payload`.
 * A held pick that no longer resolves is `refused` and names the committed model as `model`.
 */
function modelReceipt(p: ReturnType<typeof fields<ModelReceiptFields>>): SessionEvent {
  const revision = p.optInt('revision')
  const status = p.optStr('status')
  if (status !== 'confirmation_required') {
    const switched = status !== 'refused' && status !== 'noop'
    return meta({
      revision, model: modelOf(p.optStr('model'), p.optStr('provider')), pick: { is: 'settled' }, generation: p.optInt('execution_generation'),
      ...(switched ? { countsRestart: true } : {})
    })
  }
  const asked = fields<{ model?: string; provider?: string }>(p.optObj('payload') ?? {})
  const model = modelOf(asked.optStr('model'), asked.optStr('provider'))
  const token = p.optStr('confirm')
  const ask = model === null || !token ? null : { is: 'asking' as const, ask: { model, token, message: p.optStr('confirm_message') || CONFIRM_ASKED } }
  return meta({ revision, model: modelOf(p.optStr('committed_model'), p.optStr('committed_provider')), pick: ask })
}

function modelOf(model: string | null | undefined, provider: string | null | undefined): ModelRef | null {
  return model ? { id: model as ModelId, provider: provider || null } : null
}

const PLAN_STATUSES: readonly string[] = ['pending', 'in_progress', 'completed', 'cancelled'] satisfies PlanEntry['status'][]

const idOf = (raw: unknown): string | null => (isString(raw) && raw !== '' ? raw : isFiniteNumber(raw) ? String(raw) : null)

/**
 * A whole to-do list, as `todo.updated` and a snapshot's `todo_state` carry it. null for Hermes's unused store, an empty list
 * at revision 0, which holds no plan; an empty list at a later revision is a real clear (tui_gateway/tool_progress.py:117-130).
 */
function planOf(raw: unknown): Snapshot['plan'] {
  const p = fields<TodoUpdatedPayload>(raw)
  const todos = p.optList('todos')
  if (todos === null) throw new Unusable()
  const revision = p.int('revision')
  if (todos.length === 0 && revision === 0) return null
  const entries = todos.flatMap(planEntryOf)
  return { revision, entries: entries.filter((entry, index) => entries.findIndex(other => other.id === entry.id) === index) }
}

function planEntryOf(raw: unknown): PlanEntry[] {
  if (!isObject(raw)) return []
  const id = idOf(raw.id)
  const text = words(raw.content)
  if (id === null || text === null) return []
  const status = isString(raw.status) && PLAN_STATUSES.includes(raw.status) ? raw.status as PlanEntry['status'] : 'pending'
  return [{ id, text, status, parentId: idOf(raw.parent) }]
}

const HELPER_ENDS: { readonly [status: string]: HelperEnd } = {
  completed: 'completed', failed: 'failed', error: 'failed', timeout: 'timeout', interrupted: 'interrupted'
}

type SubagentFields = ReturnType<typeof fields<SubagentEventPayload>>

/** A `subagent.*` frame. Older emitters omit `subagent_id`; the delegation and task index name the helper then. */
const helperFrame = (update: (p: SubagentFields) => HelperUpdate): Shown => payload => {
  const p = fields<SubagentEventPayload>(payload)
  return {
    type: 'helper',
    id: (p.optStr('subagent_id') || `${p.optStr('delegation_id') ?? 'task'}:${p.int('task_index')}`) as HelperId,
    parentId: (p.optStr('parent_id') || null) as HelperId | null,
    depth: p.optInt('depth') ?? 0,
    goal: p.str('goal'),
    toolCount: p.optInt('tool_count'),
    update: update(p)
  }
}

function helperEnd(p: SubagentFields): HelperUpdate {
  const status = p.optStr('status')
  const summary = stripAnsi(p.optStr('summary') ?? '')
  return {
    is: 'ended',
    status: status === null ? 'completed' : Object.hasOwn(HELPER_ENDS, status) ? HELPER_ENDS[status]! : 'failed',
    durationS: p.optNum('duration_seconds'),
    summary: summary.trim() === '' ? null : summary
  }
}

const promptOpened: Shown = payload => ({ type: 'prompt.opened', ...promptOf(payload) })
const promptSettled: Shown = payload => ({ type: 'prompt.settled', id: fields<PromptSettledPayload>(payload).str('prompt_id') as PromptId })

export const SHOWN: { readonly [type: string]: Shown } = {
  /** `{}` for an ordinary admission (`gateway/session_authority.py:1239`). The turn id, when stamped, rides on the deltas. */
  'message.start': (payload, envelope) => {
    const p = fields<MessageStartPayload>(payload)
    const turnId = p.optStr('turn_id')
    return {
      type: 'turn.started',
      turnId: turnId ? turnId as TurnId : null,
      admissionId: fields<CanonicalReplayEvent>(envelope).optStr('admission_id'),
      requestText: p.optStr('display_text'),
      ...processEndOf(p.optStr('display_kind'), p.optStr('display_text'))
    }
  },
  /** `text: null` closes the text before a tool round. `segment` + `offset` (UTF-16) place a chunk (`gateway/run_turn_runner.py:263-275`). */
  'message.delta': payload => {
    const p = fields<MessageDeltaPayload>(payload)
    if (p.raw('text') === null) return { type: 'text.sealed', text: null }
    const segment = p.optInt('segment')
    const offset = p.optInt('offset')
    return { type: 'text.delta', text: p.str('text'), at: segment === null || offset === null ? null : { segment, offset } }
  },
  /** Commentary handed over whole (`gateway/run_turn_runner.py:393-394`). */
  'message.interim': payload => ({ type: 'text.sealed', text: fields<MessageInterimPayload>(payload).str('text') }),
  /** `text` is null for a streamed local turn: the deltas were the reply (`gateway/session_settlement_recovery.py:40-108`). */
  'message.complete': payload => {
    const p = fields<CanonicalComplete>(payload)
    const outcome = outcomeOf(p)
    const receipt = p.optObj('persisted_turn')
    const usage = p.optObj('usage')
    return {
      type: 'turn.ended',
      outcome,
      finalText: outcome.kind === 'failed' ? null : p.optStr('text') || null,
      rows: receipt === null ? [] : fields<PersistedTurn>(receipt).ints('row_ids'),
      userRow: receipt === null ? null : fields<PersistedTurn>(receipt).optInt('user_row_id'),
      replyRow: receipt === null ? null : fields<PersistedTurn>(receipt).optInt('final_assistant_row_id'),
      usage: usage === null ? null : parseUsage(usage)
    }
  },
  /** Spinner text while a model request is in flight (`gateway/local_viewer_events.py:44`). */
  'thinking.delta': () => ({ type: 'thinking' }),
  'reasoning.delta': payload => ({ type: 'reasoning', text: fields<StreamDeltaPayload>(payload).str('text'), whole: false }),
  /** The whole block, which may repeat the deltas Hermes already streamed for it. */
  'reasoning.available': payload => ({ type: 'reasoning', text: fields<StreamDeltaPayload>(payload).str('text'), whole: true }),
  'todo.updated': payload => {
    const plan = planOf(payload)
    return plan === null ? null : { type: 'plan', ...plan }
  },
  'subagent.spawn_requested': helperFrame(() => ({ is: 'queued' })),
  'subagent.start': helperFrame(() => ({ is: 'working', doing: null })),
  'subagent.thinking': helperFrame(() => ({ is: 'working', doing: 'thinking' })),
  'subagent.progress': helperFrame(() => ({ is: 'progress' })),
  'subagent.tool': helperFrame(p => ({ is: 'tool', name: p.optStr('tool_name') || 'tool', preview: p.optStr('tool_preview') || p.optStr('text') || null })),
  'subagent.complete': helperFrame(helperEnd),
  'tool.generating': payload => ({ type: 'tool.announced', name: fields<ToolGeneratingPayload>(payload).str('name') }),
  'tool.start': payload => {
    const p = fields<ToolStartPayload>(payload)
    const args = p.raw('args') ?? {}
    if (!isJsonObject(args)) throw new Unusable()
    return { type: 'tool.started', id: toolIdOf(p.str('tool_id')), name: p.str('name'), args }
  },
  'tool.progress': payload => {
    const p = fields<ToolProgressPayload>(payload)
    const total = p.optNum('total')
    const count = `${p.optNum('progress') ?? 0}${total === null ? '' : ` of ${total}`}`
    return { type: 'tool.progress', id: toolIdOf(p.str('tool_id')), note: stripAnsi(p.optStr('message') || count) }
  },
  'tool.complete': payload => {
    const p = fields<CanonicalToolComplete>(payload)
    const args = p.raw('args') ?? null
    const diff = p.optStr('inline_diff')
    if (args !== null && !isJsonObject(args)) throw new Unusable()
    return {
      type: 'tool.finished',
      id: toolIdOf(p.str('tool_id')),
      name: p.str('name'),
      args,
      durationS: p.optNum('duration_s'),
      diffs: diff === null ? [] : parseInlineDiff(diff),
      image: p.optStr('image_path') || null,
      result: parseToolResult(p.raw('result'), p.optStr('result_text'), p.optBool('is_error') ?? false)
    }
  },
  /** The four MoA facade events, each a step of one round (`gateway/local_viewer_events.py:129-161`). */
  'moa.progress': payload => {
    const p = fields<MoaProgressPayload>(payload)
    return { type: 'moa', step: { is: 'progress', done: p.int('refs_done'), total: p.int('refs_total') } }
  },
  'moa.reference': payload => {
    const p = fields<MoaReferencePayload>(payload)
    return { type: 'moa', step: { is: 'reference', label: p.str('label'), text: stripAnsi(p.str('text')) } }
  },
  'moa.phase': payload => {
    const p = fields<MoaPhasePayload>(payload)
    if (p.str('phase') !== 'aggregator') throw new Unusable()
    return { type: 'moa', step: { is: 'aggregating', by: p.optStr('aggregator') || null } }
  },
  'moa.aggregating': payload => ({ type: 'moa', step: { is: 'aggregating', by: fields<MoaAggregatingPayload>(payload).optStr('aggregator') || null } }),
  'status.update': payload => {
    const p = fields<StatusUpdatePayload>(payload)
    const kind = p.str('kind')
    // A process ended or matched a watch, or a kanban task moved (tui_gateway/session_notifications.py:613,723).
    if (kind === 'process') {
      const text = stripAnsi(p.optStr('text') ?? '')
      return PROCESS_ENDED.test(text) ? { type: 'processes.ended', text } : { type: 'processes.changed' }
    }
    return { type: 'status', about: STATUS_ABOUT[kind] ?? 'other', text: stripAnsi(p.str('text')) }
  },
  'agent.print': payload => ({ type: 'status', about: 'print', text: stripAnsi(fields<AgentPrintPayload>(payload).str('text')) }),
  'notification.show': payload => ({ type: 'notice.shown', notice: noticeOf(payload) }),
  'notification.clear': payload => ({ type: 'notice.cleared', key: fields<NotificationClearPayload>(payload).str('key') }),
  'approval.request': promptOpened,
  'clarify.request': promptOpened,
  'approval.settled': promptSettled,
  'clarify.settled': promptSettled,
  'approval.cancelled': payload => ({ type: 'prompts.cancelled', ids: fields<ApprovalCancelledPayload>(payload).strs('request_ids') as PromptId[] }),
  /** A side agent's answer, published on the chat's stream with no generation (gateway/session_tui_side.py:156-158). */
  'btw.complete': payload => sideAnswer(payload, 'btw'),
  'background.complete': payload => sideAnswer(payload, 'background'),
  /** A reason outside Hermes's own five reads as withdrawn (`RequestCancelReason`, tui_gateway/contracts/server_requests.py:372-377). */
  'request.cancel': payload => {
    const p = fields<RequestCancelPayload>(payload)
    return { type: 'request.cancelled', id: p.str('id') as RequestId, why: CANCEL_WHY[p.str('reason')] ?? 'withdrawn' }
  },
  /** The card of `manage_connections`, opened on the turn that called it (gateway/local_desktop_ui.py:278). */
  'connection.request': (payload, envelope) => ({ type: 'connect', card: connectCard(payload, envelope), settled: null }),
  /**
   * Each change of the card, with the whole card (gateway/local_desktop_ui.py:132-151). The frame
   * with `settled` is its last. An operation of the account, not of a chat, is not this chat's card.
   */
  'connection.update': (payload, envelope) => {
    const p = fields<ConnectionUpdatePayload>(payload)
    if (fields<{ type: string }>(p.optObj('owner') ?? {}).optStr('type') !== 'session') return null
    const settled = p.optBool('settled') === true ? SETTLED_BY[p.optStr('settled_by') ?? ''] ?? 'withdrawn' : null
    return { type: 'connect', card: connectCard(payload, envelope), settled }
  },
  'session.info': payload => {
    const p = fields<CanonicalSessionInfo>(payload)
    // Its execution_generation is how an attached viewer learns a generation a policy change moved (gateway/session_authority.py:484-495).
    return meta({
      title: p.optStr('title'), revision: p.optInt('revision'), queue: p.optList('pending')?.map(admissionOf) ?? null,
      model: modelOf(p.optStr('model'), p.optStr('provider')), cwd: p.optStr('cwd') || null, tuning: saidIn(payload), generation: p.optInt('execution_generation')
    })
  },
  /** A tick after each model call of a turn (`gateway/session_usage.py:176-186`). */
  'session.usage': payload => ({ type: 'usage', context: parseUsage(fields<SessionUsagePayload>(payload).optObj('usage') ?? {}).context }),
  'session.title': payload => meta({ title: fields<SessionTitlePayload>(payload).str('title') }),
  /** A committed `session.mutate` result (`gateway/session_mutations.py:352`). */
  'session.updated': payload => {
    const p = fields<ModelReceiptFields>(payload)
    if (p.optStr('operation') === 'model' && p.optStr('status') !== 'deferred') return modelReceipt(p)
    // A rewind receipt names the row it cut before as `target_message.id` (persistence/sqlite/authority/_mutation.py:192-198).
    const target = p.optStr('operation') === 'rewind' ? p.optObj('target_message') : null
    return meta({
      title: p.optStr('title'), revision: p.optInt('revision'), generation: p.optInt('execution_generation'),
      cutBefore: target === null ? null : fields<{ id?: number }>(target).optInt('id'),
      ...(REWRITES.has(p.optStr('operation') ?? '') ? { rewritten: true } : {})
    })
  },
  error: payload => ({ type: 'notice', tone: 'error', text: stripAnsi(fields<ErrorPayload>(payload).str('message')) }),
  /** gateway/session_control_actions.py:76-84: the whole snapshot, on every change from any client. */
  'session.control.update': payload => {
    const snapshot = fields<{ control: SessionControlSnapshot }>(payload).optObj('control')
    if (snapshot === null) throw new Unusable()
    return { type: 'control', control: parseControl(snapshot) }
  }
}

const nonBlank = (text: string | null) => (text === null || text.trim() === '' ? null : text)

export const FOR_WINDOW: { readonly [type: string]: (payload: unknown) => PaneAsk } = {
  'preview.open': payload => {
    const p = fields<PreviewOpenPayload>(payload)
    const url = nonBlank(p.str('url'))
    if (url === null) throw new Unusable()
    return { do: 'open', url, label: nonBlank(p.optStr('label')) }
  },
  'preview.close': payload => ({ do: 'close', url: nonBlank(fields<PreviewClosePayload>(payload).optStr('url')) })
}

/** The receipts of operations that replace the chat's stored rows (gateway/session_mutations.py:381-383). A rewind names its cut instead. */
const REWRITES: ReadonlySet<string> = new Set(['compress', 'reset'])

export const UNSHOWN: ReadonlySet<string> = new Set([
  /** Every canonical turn publishes it (`gateway/run_turn_progress.py:1092`); not in the generated contract. */
  'agent.step',
  'agent.terminal.output', 'billing.step_up.verification', 'bot_relay.outbox.pending',
  'browser.progress', 'free_tier.challenge', 'gateway.ready',
  'message.reaction', 'notice', 'onboarding.ended', 'pairing.changed', 'pane.reveal', 'pet.changed', 'pet.generate.progress',
  'pet.hatch.progress', 'platforms.changed', 'preview.restart.complete',
  'preview.restart.progress', 'projects.changed', 'reaction',
  'review.summary', 'session.reclaimed', 'session.resume_progress',
  'setup.ready', 'skin.changed', 'terminal.close', 'tip.show', 'tool.output_risk', 'voice.interrupted', 'voice.partial', 'voice.status', 'voice.transcript', 'wake.detected'
])

/**
 * `status.update` kinds: `compacting` is a compaction's progress line, re-tagged by Hermes from its
 * mark (`agent/conversation_compression.py:157-166`), and `compacted` its end. A goal check's verdict
 * is `goal` (`gateway/run_goals.py:238-246`). `warn` is `_emit_warning`.
 */
const STATUS_ABOUT: { readonly [kind: string]: StatusAbout } = { compacting: 'compacting', compacted: 'compacted', goal: 'goal', warn: 'warning' }
/** The titles Hermes gives the end of background processes (tools/process_registry_notifications.py:439). A watch match, a subagent and a kanban task say other words. */
const PROCESS_ENDED = /^(?:Background Process (?:Finished|Failed|Terminated|Lost)\b|\d+ Background Processes Finished$)/
/** The canonical route starts a turn for a process's end, and its `message.start` carries the end's card (gateway/session_automation.py:394-406). */
const processEndOf = (kind: string | null | undefined, text: string | null | undefined): { readonly processEnd?: string } =>
  kind === 'process_complete' && typeof text === 'string' && text.trim() !== '' ? { processEnd: text } : {}

const NOTICE_LEVELS: readonly string[] = ['info', 'warn', 'error', 'success'] satisfies ShownNotice['level'][]

/** `AgentNotice` as `run_turn_progress.py:1119-1127` publishes it. */
function noticeOf(payload: Obj): ShownNotice {
  const p = fields<NotificationShowPayload>(payload)
  const text = stripAnsi(p.str('text'))
  const level = p.optStr('level') ?? 'info'
  const ttl = p.optNum('ttl_ms')
  return {
    key: p.optStr('key') || p.optStr('id') || text,
    level: NOTICE_LEVELS.includes(level) ? level as ShownNotice['level'] : 'info',
    text,
    detail: p.optStr('detail') || null,
    ttlMs: p.optStr('kind') === 'ttl' && ttl !== null && ttl > 0 ? ttl : null
  }
}

/**
 * `status` is the contract's TurnStatus. Without one, `outcome` decides the way Hermes derives the
 * status from it (`gateway/session_settlement_recovery.py:45-47`, where `interrupted` goes out as `cancelled`).
 */
function outcomeOf(p: ReturnType<typeof fields<CanonicalComplete>>): Outcome {
  const status = p.optStr('status')
  const outcome = p.optStr('outcome')
  if (status === 'complete' || (status === null && outcome === 'completed')) return COMPLETE
  if (status === 'interrupted' || (status === null && outcome === 'cancelled')) return STOPPED
  if (status === null && outcome === null) throw new Unusable()
  const surface = p.optObj('error_surface')
  const said = surface === null ? null : fields<ErrorSurface>(surface)
  return {
    kind: 'failed',
    message: stripAnsi(p.optStr('failure_reason') || p.optStr('error') || p.optStr('text') || 'Hermes said the turn failed and gave no reason.'),
    code: said?.optStr('code') ?? null,
    retryable: said?.optBool('retryable') ?? p.optBool('recoverable') ?? false
  }
}

function toolIdOf(id: string): ToolId {
  if (id === '') throw new Unusable()
  return id as ToolId
}

function stampOf(envelope: Obj): Stamp | null {
  return usable(() => {
    const frame = fields<CanonicalReplayEvent>(envelope)
    const epoch = frame.str('replay_epoch')
    const seq = frame.int('seq')
    if (epoch === '' || seq === 0) throw new Unusable()
    return { epoch, seq, generation: frame.optInt('execution_generation') as Generation | null }
  })
}

export function parseEvent(params: unknown): ParsedEvent {
  if (!isObject(params) || typeof params.type !== 'string' || params.type === '') return { scope: 'unrouted', type: '', why: 'not an event' }
  const { type, session_id: id, payload } = params
  if (type === 'sessions.changed' || type === 'cron.changed') return { scope: 'app', event: type }
  if (type === 'skills.changed') return { scope: 'skills' }
  if (type === 'groups.changed') return { scope: 'groups', rooms: roomsMoved(payload) }
  if (type === 'display.status') {
    const facts = parseScreenFacts(payload)
    return facts === null ? { scope: 'unrouted', type, why: 'unusable payload' } : { scope: 'display', ...facts }
  }
  if (type === 'display.lease') {
    const moved = usable(() => {
      const p = fields<DisplayLeasePayload>(payload)
      return { key: p.str('profile_key'), lease: leaseOf(p.raw('lease')) }
    })
    return moved === null ? { scope: 'unrouted', type, why: 'unusable payload' } : { scope: 'display', running: null, setup: null, ...moved }
  }
  if (type === 'display.install.log' || type === 'display.install.done') {
    const told = usable(() => {
      const p = fields<DisplayInstallLogPayload & DisplayInstallDonePayload>(payload)
      const key = p.str('profile_key')
      if (type === 'display.install.log') return { key, step: { line: stripAnsi(p.str('line')) } }
      const facts = parseScreenFacts(p.raw('status'))
      const code = p.raw('code')
      // A cancelled install ends with -1 and a machine without sudo with -2, so the code is not a count.
      if (facts === null || !Number.isSafeInteger(code)) throw new Unusable()
      return { key, step: { code: code as number, facts } }
    })
    return told === null ? { scope: 'unrouted', type, why: 'unusable payload' } : { scope: 'install', ...told }
  }
  if (typeof id !== 'string' || id === '') return { scope: 'unrouted', type, why: 'no session id' }
  const sessionId = id as SessionId
  if (type === 'session.replay_gap') return { scope: 'gap', sessionId }
  const stamp = stampOf(params)
  if (stamp === null) return { scope: 'unrouted', type, why: 'no stream position' }
  if (Object.hasOwn(FOR_WINDOW, type)) {
    const ask = usable(() => FOR_WINDOW[type]!(payload))
    return ask === null ? { scope: 'session', sessionId, type, stamp, event: null, skipped: 'invalid' } : { scope: 'session', sessionId, type, stamp, event: null, skipped: 'window', ask }
  }
  const shown = Object.hasOwn(SHOWN, type) ? SHOWN[type] : undefined
  if (shown === undefined) return { scope: 'session', sessionId, type, stamp, event: null, skipped: 'unshown' }
  const parsed = isObject(payload) ? usable(() => ({ event: shown(payload, params) })) : null
  if (parsed === null) return { scope: 'session', sessionId, type, stamp, event: null, skipped: 'invalid' }
  if (parsed.event === null) return { scope: 'session', sessionId, type, stamp, event: null, skipped: 'unshown' }
  return { scope: 'session', sessionId, type, stamp, event: parsed.event }
}

/**
 * The switches a `session.info` names. Hermes says `reasoning_effort` `''` for the model's own level
 * and `fast` as whether the chat's tier is fast on its model (gateway/session_local.py:486-503).
 */
function saidIn(info: unknown): Partial<SaidTuning> {
  const p = fields<CanonicalSessionInfo>(info)
  const effort = p.optStr('reasoning_effort')
  const fast = p.optBool('fast')
  const yolo = p.optBool('yolo')
  return {
    ...(effort === null ? {} : { effort: effort === '' ? 'default' : EFFORTS.find(level => level === effort) ?? null }),
    ...(fast === null ? {} : { fast }),
    ...(yolo === null ? {} : { yolo })
  }
}

/**
 * `messages_omitted` -> history null. Otherwise history comes from `display_messages`, the gateway's
 * own display rows, through `parseRows`. `older` is set when the first stored row carries
 * `archived_truncated` (`gateway/session_local_recovery.py:388`), which only `messages` keeps.
 */
/** The events `parseEvent` files under `display` and `install`. */
export const DISPLAY_EVENTS: ReadonlySet<string> = new Set(['display.status', 'display.lease', 'display.install.log', 'display.install.done'])

/**
 * What a stopped screen needs, in the order Hermes's own Screen pane reads `DisplayStatus` (apps/desktop/src/plugins/hermes-bots/screen-pane.tsx:438-486):
 * a machine that is not Linux, missing programs, then a blocker.
 */
function setupOf(p: ReturnType<typeof fields<DisplayStatus>>): ScreenSetup {
  if (p.optBool('supported') === false) return { needs: 'host' }
  if (p.optBool('installed') === false) {
    const command = p.optStr('install_command')
    return command === null || command.trim() === '' ? { needs: 'packages' } : { needs: 'install', command: command.trim() }
  }
  const blocker = p.optStr('blocker')
  return blocker === null || blocker.trim() === '' ? { needs: 'start' } : { needs: 'blocked', why: blocker.trim() }
}

function leaseOf(raw: unknown): Lease {
  const p = fields<DisplayLease>(raw)
  const holder = p.str('holder')
  if (holder !== 'agent' && holder !== 'human') throw new Unusable()
  return { holder, viewerHash: p.optStr('viewer_hash'), epoch: p.int('epoch') }
}

/** `display.status`'s reply and event: `DisplayStatus` (tui_gateway/methods_display.py:31-35). null when unusable. */
export function parseScreenFacts(status: DisplayStatus | unknown): ScreenFacts | null {
  return usable(() => {
    const p = fields<DisplayStatus>(status)
    const running = p.optBool('running')
    if (running === null) throw new Unusable()
    return { key: p.str('profile_key'), running, setup: setupOf(p), lease: leaseOf(p.raw('lease')) }
  })
}

export const parseLease = (reply: DisplayLeaseResult): Lease | null => usable(() => leaseOf(fields<DisplayLeaseResult>(reply).raw('lease')))

const SCREEN_FRAME = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/

/** A frame of the screen as a data URL. null while Hermes sends none: the screen is stopped, or a person has control. */
export function parseThumbnail(reply: DisplayThumbnailResult): string | null {
  const frame = usable(() => fields<DisplayThumbnailResult>(reply).optStr('data_url'))
  return frame !== null && SCREEN_FRAME.test(frame) ? frame : null
}

/** `display.observe`: a ticket for one socket at `path`, and the viewer id Hermes minted for this connection. */
export const parseObserved = (reply: DisplayObserveResult): { readonly ticket: string; readonly path: string; readonly viewerId: string } | null =>
  usable(() => {
    const p = fields<DisplayObserveResult>(reply)
    const path = p.str('path')
    // Resolved against the gateway's origin, so only a plain path may name it: `//host/` would leave that origin with the ticket.
    if (!/^\/[\w.\-/]*$/.test(path) || path.startsWith('//')) throw new Unusable()
    return { ticket: p.str('ticket'), path, viewerId: p.str('viewer_id') }
  })

export function parseSnapshot(reply: CanonicalSnapshot): Snapshot {
  const first = reply.messages[0]
  return {
    id: reply.session_id as SessionId,
    title: reply.info.title ?? '',
    cwd: reply.info.cwd || null,
    model: modelOf(reply.info.model, reply.info.provider),
    tuning: { effort: null, fast: null, yolo: null, ...saidIn(reply.info) },
    running: reply.running,
    generation: reply.execution_generation as Generation,
    revision: reply.revision,
    subscriptionId: reply.subscription_id,
    watermark: { epoch: reply.replay_epoch, seq: reply.last_sequence },
    queue: parsePending(reply.pending),
    prompts: reply.prompts.flatMap(prompt => {
      const parsed = usable(() => promptOf(prompt))
      return parsed === null ? [] : [{ id: parsed.id, generation: parsed.generation, ask: parsed.ask }]
    }),
    plan: usable(() => planOf(reply.todo_state)),
    history: reply.messages_omitted === true ? null : {
      ...parseRows(reply.display_messages ?? []),
      older: first?.['archived_truncated'] === true ? { cursor: null } : null
    },
    openRequests: [
      ...(reply.open_requests ?? []).map(parseServerRequest),
      ...(isObject(reply.pending_connection) ? [parseServerRequest({ id: String(reply.pending_connection.op_id), method: CONNECT, params: { ...reply.pending_connection, session_id: reply.session_id } })] : [])
    ]
  }
}

/**
 * Hermes's status-bar view of a session's usage, as `usage` on `message.complete` and on a `session.usage` tick.
 * Its counters are the running totals of the session's agent (`tui_gateway/server.py:1270-1279`). Only the token
 * counts and the context fill are read. Hermes leaves the fill out until a model call has sized it
 * (`gateway/session_usage.py:139-146`).
 */
export function parseUsage(view: Usage): SessionUsage {
  return usable(() => {
    const p = fields<Usage>(view)
    const input = p.optInt('input')
    const output = p.optInt('output')
    const used = p.optInt('context_used')
    const max = p.optInt('context_max')
    return {
      totals: input === null || output === null ? null : { input, output, reasoning: p.optInt('reasoning') ?? 0 },
      context: used === null || !max ? null : {
        used, max, percent: p.optNum('context_percent') ?? percentOf(used, max), estimated: p.optBool('context_estimated') ?? false
      }
    }
  }) ?? NO_USAGE
}

/** `process.list` (gateway/session_ancillary.py:655-671). A row it cannot use is left out. */
export function parseProcesses(reply: ProcessListResult): readonly BackgroundProcess[] {
  return (Array.isArray(reply.processes) ? reply.processes : []).flatMap(row => usable(() => processOf(row)) ?? [])
}

function processOf(row: unknown): BackgroundProcess {
  const p = fields<ProcessEntry>(row)
  const exited = p.optStr('status') === 'exited'
  return {
    id: p.str('session_id') as ProcessId,
    command: stripAnsi(p.optStr('command') ?? ''),
    state: exited
      ? { s: 'exited', code: p.optNum('exit_code'), why: p.optStr('completion_reason') || null, at: unixMs(p.optNum('exited_at')) }
      : { s: 'running' },
    startedAt: unixMs(p.optNum('started_epoch')),
    tail: stripAnsi(p.optStr('output_tail') ?? '').replace(WRAPPER_LINE, '')
  }
}

/**
 * A line Hermes's shell wrapper prints around each command, with the newline it puts before it: the pipeline's
 * statuses, the folder it ended in, or the folder it fell back to. Hermes cuts them from a command's result
 * (tools/environments/base_session_env.py `_split_cwd_marker`) but not from a background process's output.
 * Only a whole line holding a pair of one kind and one id is the wrapper's; text that merely looks like one stays.
 */
const WRAPPER_LINE = /(?:\n|^)__HERMES_(PIPE|CWD|CWDFB)_([0-9a-f]{12})__[^\n]*__HERMES_\1_\2__(?:\n|$)/g

/** Hermes's seconds since the epoch, where 0 means never. */
const unixMs = (seconds: number | null): number | null => (seconds === null || seconds <= 0 ? null : Math.round(seconds * 1000))

/** A part Hermes says in a way Highwing cannot read is left out, as if the chat had none. */
export function parseControl(snapshot: unknown): SessionControl {
  const p = usable(() => fields<SessionControlSnapshot>(snapshot))
  const part = <T>(key: 'goal' | 'loop' | 'heartbeat', parse: (raw: Obj) => T): T | null => {
    const raw = p?.optObj(key) ?? null
    return raw === null ? null : usable(() => parse(raw))
  }
  return { goal: part('goal', goalOf), loop: part('loop', loopOf), heartbeat: part('heartbeat', heartbeatOf) }
}

const GOAL_STATUSES: readonly string[] = ['active', 'paused', 'done'] satisfies Goal['status'][]
const GOAL_VERDICTS: readonly string[] = ['done', 'blocked', 'continue', 'wait', 'skipped'] satisfies GoalVerdict[]
const GOAL_PARTS: { readonly [P in GoalPart]: string } = { outcome: 'outcome', verification: 'verification', constraints: 'constraints', boundaries: 'boundaries', stopWhen: 'stop_when' }

function oneOf<T extends string>(raw: string | null, allowed: readonly string[]): T {
  if (raw === null || !allowed.includes(raw)) throw new Unusable()
  return raw as T
}

const said = (text: string | null): string | null => (text === null || text.trim() === '' ? null : text)

/** tui_gateway/methods_session_control.py:49-95 */
function goalOf(raw: Obj): Goal {
  const g = fields<GoalSnapshot>(raw)
  const contract = g.optObj('contract') ?? {}
  const verdict = g.optStr('last_verdict')
  return {
    title: g.str('title'),
    status: oneOf(g.str('status'), GOAL_STATUSES),
    turns: { used: g.int('turns_used'), max: g.int('max_turns') },
    contract: Object.fromEntries(Object.entries(GOAL_PARTS).map(([part, key]) => [part, said(isString(contract[key]) ? contract[key] : null)])) as Goal['contract'],
    subgoals: (g.optList('subgoals') ?? []).filter(isString),
    gates: (g.optList('gates') ?? []).flatMap(gate => usable(() => {
      const r = fields<{ command: string; attempts: number; max_retries: number; last_exit_code: number | null }>(gate)
      return [{ command: r.str('command'), attempts: r.int('attempts'), maxRetries: r.int('max_retries'), lastExit: r.optNum('last_exit_code') }]
    }) ?? []),
    pausedWhy: said(g.optStr('paused_reason')),
    verdict: verdict === null || !GOAL_VERDICTS.includes(verdict) ? null : { is: verdict as GoalVerdict, why: said(g.optStr('last_reason')) },
    waiting: usable(() => waitOf(g.optObj('wait_barrier')))
  }
}

function waitOf(raw: Obj | null): GoalWait | null {
  if (raw === null) return null
  const w = fields<{ type: string; until_at: number; target: string | number; reason: string }>(raw)
  const why = said(w.optStr('reason'))
  const target = w.raw('target')
  switch (w.str('type')) {
    case 'until': {
      const until = unixMs(w.optNum('until_at'))
      if (until === null) throw new Unusable()
      return { on: 'time', until, why }
    }
    case 'session':
      if (!isString(target)) throw new Unusable()
      return { on: 'session', session: target, why }
    case 'pid':
      if (!isCount(target)) throw new Unusable()
      return { on: 'process', pid: target, why }
    default:
      throw new Unusable()
  }
}

const LOOP_MODES: { readonly [mode: string]: Loop['mode'] } = { interval: 'interval', self_paced: 'self-paced' }

/** tui_gateway/methods_session_control.py:98-122 */
function loopOf(raw: Obj): Loop {
  const l = fields<LoopSnapshot>(raw)
  const mode = LOOP_MODES[l.str('mode')]
  if (mode === undefined) throw new Unusable()
  return {
    prompt: l.str('prompt'),
    status: oneOf(l.str('status'), GOAL_STATUSES),
    mode,
    everyS: l.optNum('interval_seconds') ?? 0,
    ticks: { fired: l.int('ticks_fired'), max: l.int('max_ticks') },
    nextAt: unixMs(l.optNum('next_due_at')),
    heldByGoal: l.optBool('deferred_by_goal') ?? false,
    awaiting: l.optBool('awaiting_response') ?? false,
    pausedWhy: said(l.optStr('paused_reason')),
    stoppedWhy: said(l.optStr('last_stop_reason'))
  }
}

/** tui_gateway/methods_session_control.py:125-136 */
function heartbeatOf(raw: Obj): Heartbeat {
  const h = fields<HeartbeatSnapshot>(raw)
  return {
    prompt: h.str('prompt'),
    status: oneOf(h.str('status'), ['active', 'paused']),
    everyS: h.optNum('interval_seconds') ?? 0,
    fired: h.int('fire_count'),
    lastAt: unixMs(h.optNum('last_fired_at'))
  }
}

/** `rollback.list` (gateway/session_tui_ops.py:254-258). */
export function parseCheckpoints(reply: RollbackListResult): Checkpoints {
  if (reply.enabled !== true) return { kept: 'off' }
  const items = (Array.isArray(reply.checkpoints) ? reply.checkpoints : []).flatMap(row => usable(() => {
    const c = fields<RollbackCheckpoint>(row)
    return [{ id: c.str('hash') as CheckpointId, at: said(c.optStr('timestamp')), reason: c.optStr('message') ?? '' }]
  }) ?? [])
  return { kept: 'on', items }
}

export function parseCheckpointDiff(reply: RollbackDiffResult): CheckpointDiff {
  return { stat: stripAnsi(isString(reply.stat) ? reply.stat : ''), patch: stripAnsi(isString(reply.diff) ? reply.diff : '') }
}

/** `rollback.restore` (agent/checkpoints/manager.py:1242-1500, gateway/session_tui_ops.py:310-313). A failed one names its reason in `error`. */
export function parseRestored(reply: RollbackRestoreResult): Restored | { readonly failed: string } {
  if (reply.success !== true) return { failed: isString(reply.error) && reply.error.trim() !== '' ? reply.error : 'Hermes could not restore that checkpoint.' }
  const names = (raw: unknown): readonly string[] | null => (Array.isArray(raw) ? raw.filter(isString) : null)
  return {
    files: names(reply.restored_files),
    kept: names(reply.skipped_user_edits) ?? [],
    lastTurn: (reply.history_removed ?? 0) > 0 ? 'removed' : 'kept'
  }
}

/**
 * `session.stats`: the counters that view is built from, read the way Hermes builds it
 * (`tui_usage`, `gateway/session_usage.py:130-147`). The canonical gateway has no `session.usage` method.
 */
export function parseStats(reply: SessionStats): SessionUsage {
  return usable(() => {
    const p = fields<SessionStats>(reply)
    const used = p.optInt('last_prompt_tokens')
    const max = p.optInt('context_length')
    return {
      totals: {
        input: p.optInt('input_tokens') || p.optInt('prompt_tokens') || 0,
        output: p.optInt('output_tokens') || p.optInt('completion_tokens') || 0,
        reasoning: p.optInt('reasoning_tokens') ?? 0
      },
      context: !used || !max ? null : {
        used: Math.min(used, max), max, percent: percentOf(Math.min(used, max), max),
        estimated: (p.optStr('context_source') ?? 'provider_usage') !== 'provider_usage'
      }
    }
  }) ?? NO_USAGE
}

const NO_USAGE: SessionUsage = { totals: null, context: null }
const percentOf = (used: number, max: number) => Math.max(0, Math.min(100, Math.round(used / max * 100)))

export function parseContextBreakdown(reply: SessionContextBreakdownResult): ContextBreakdown {
  return usable(() => {
    const p = fields<SessionContextBreakdownResult>(reply)
    return {
      model: p.optStr('model') || null,
      used: p.optNum('context_used') ?? 0,
      max: p.optNum('context_max') ?? 0,
      percent: p.optNum('context_percent') ?? 0,
      estimated: p.optBool('context_estimated') ?? false,
      categories: (p.optList('categories') ?? []).flatMap(row => usable(() => categoryOf(row)) ?? [])
    }
  }) ?? NO_BREAKDOWN
}

function categoryOf(row: unknown): ContextBreakdown['categories'][number] {
  const c = fields<ContextCategory>(row)
  const id = c.str('id')
  return { id, label: c.optStr('label') || id, tokens: c.int('tokens') }
}

const NO_BREAKDOWN: ContextBreakdown = { model: null, used: 0, max: 0, percent: 0, estimated: false, categories: [] }

const PATH_ROW = /^@(file|folder):(.+)$/s

/** The rows of a `complete.path` reply that name a file or folder. Profile rows, directive hints and plugin rows share the list and are left out. */
export function parsePathMatches(reply: CompletionItemsResult): readonly PathMatch[] {
  return (usable(() => fields<CompletionItemsResult>(reply).optList('items')) ?? []).flatMap(row => {
    const text = usable(() => fields<CompletionItem>(row).str('text'))
    const match = text === null ? null : PATH_ROW.exec(text)
    return match === null ? [] : [{ path: match[2] as string, folder: match[1] === 'folder' || (match[2] as string).endsWith('/') }]
  })
}

export function parsePending(rows: readonly unknown[]): Admission[] {
  return rows.flatMap(row => usable(() => admissionOf(row)) ?? [])
}

/** `config.get` and `config.set` of `show_reasoning` answer `'1'` or `'0'` (`gateway/session_busy_controls.py:90-108`). */
export function parseShown(reply: { readonly value?: unknown }): boolean | null {
  return reply.value === '1' ? true : reply.value === '0' ? false : null
}

/** The report of a compression, committed or with nothing to remove: Hermes's headline, size line and note (agent/manual_compression_feedback.py:88-96). */
export function parseCompressed(reply: SessionMutateResult): string | null {
  const summary = isObject(reply.summary) ? reply.summary : {}
  const lines = [summary.headline, summary.token_line, summary.note].filter((line): line is string => isString(line) && line.trim() !== '')
  return lines.length === 0 ? null : lines.map(line => stripAnsi(line).trim()).join('\n')
}

/** `config.set` of `fast` answers the tier by its word: `fast` or `ultrafast` for a fast one, `normal` for none (agent/fast_mode.py:54-56). */
export function parseFast(reply: { readonly value?: unknown }): boolean | null {
  return isString(reply.value) ? reply.value === 'fast' || reply.value === 'ultrafast' : null
}

const BUSY_MODES: readonly string[] = ['queue', 'steer', 'interrupt'] satisfies BusyMode[]

/** `config.get` and `config.set` of `approval_mode` answer the bot's mode by name (gateway/session_config.py:107-108, gateway/session_tui_config.py:337-350). */
export function parseApprovalMode(value: unknown): ApprovalMode | null {
  return APPROVAL_MODES.find(mode => mode === value) ?? null
}

/** `config.get` and `config.set` of `busy` answer the mode by name (`gateway/session_busy_controls.py:30-72`). */
export function parseBusy(reply: { readonly value?: unknown }): BusyMode | null {
  return isString(reply.value) && BUSY_MODES.includes(reply.value) ? reply.value as BusyMode : null
}

/** What `session.steer` or `session.redirect` did with the words (`CanonicalCorrectionAck`, tui_gateway/contracts/canonical_sessions.py:306-321). */
export type Correction =
  | 'taken'
  /** No agent saw them (`delivered: false`), so they are safe to send as a message. A bare stop phrase that ended a voice chat reads so too: a submit of it is dropped the same way. */
  | 'unread'
  /** `rejected` with no `delivered`: they may have reached the agent, so they are never sent again. */
  | 'unsure'

export function parseCorrection(reply: CanonicalCorrectionResult): Correction {
  if (!('status' in reply)) return 'unread'
  if (reply.status !== 'rejected') return 'taken'
  return reply.delivered === false ? 'unread' : 'unsure'
}

export function parseModelMenu(reply: ModelOptionsResult): ModelMenu {
  const options = (Array.isArray(reply.providers) ? reply.providers : []).flatMap(row => usable(() => providerOptions(row)) ?? [])
  const unique = options.filter((option, index) =>
    options.findIndex(other => other.id === option.id && other.provider === option.provider) === index)
  return { options: unique, fallback: modelOf(typeof reply.model === 'string' ? reply.model : null, typeof reply.provider === 'string' ? reply.provider : null) }
}

function providerOptions(row: unknown): ModelOption[] {
  const p = fields<ModelOptionProvider>(row)
  if (p.optBool('authenticated') === false) return []
  const provider = p.str('slug')
  const providerName = p.optStr('name') || provider
  const unavailable = new Set(p.optList('unavailable_models')?.filter(isString) ?? [])
  return (p.optList('models') ?? [])
    .filter((model): model is string => isString(model) && model !== '' && !unavailable.has(model))
    .map(model => ({ id: model as ModelId, provider, providerName }))
}

export type ModelReceipt =
  | { readonly status: 'committed' }
  | { readonly status: 'deferred'; readonly during: Generation | null }
  | { readonly status: 'confirm'; readonly confirm: ModelConfirm }
  | { readonly status: 'confirm-without-token'; readonly message: string }

export function parseModelReceipt(reply: SessionMutateResult): ModelReceipt {
  return usable(() => receiptOf(reply)) ?? COMMITTED
}

function receiptOf(reply: SessionMutateResult): ModelReceipt {
  const p = fields<SessionMutateResult & { status?: string; execution_generation?: number; confirm?: string; confirm_message?: string }>(reply)
  switch (p.optStr('status')) {
    case 'deferred':
      return { status: 'deferred', during: p.optInt('execution_generation') as Generation | null }
    case 'confirmation_required': {
      const token = p.optStr('confirm')
      const message = p.optStr('confirm_message') || CONFIRM_ASKED
      return token ? { status: 'confirm', confirm: { token, message } } : { status: 'confirm-without-token', message }
    }
    default:
      return COMMITTED
  }
}

const COMMITTED: ModelReceipt = { status: 'committed' }

const CONFIRM_ASKED = 'Hermes asks you to confirm this model before it switches.'

export function parseReplay(reply: CanonicalEventsResult): Replay {
  const events = reply.events.flatMap((params): StampedEvent[] => {
    const parsed = parseEvent(params)
    return parsed.scope === 'session' ? [{ stamp: parsed.stamp, event: parsed.event, seenAt: null }] : []
  })
  return { snapshotRequired: reply.snapshot_required, epoch: reply.epoch, events }
}

/** Consecutive `session.transcript` pages of older rows, newest page first. Same row parser as the snapshot. */
export function parseTranscript(pages: readonly StoredTranscriptResult[]): HistoryPage {
  const oldestFirst = pages.toReversed()
  const cursor = oldestFirst[0]?.next_cursor ?? null
  return { ...parseRows(oldestFirst.flatMap(page => page.rows)), older: cursor === null ? null : { cursor } }
}

/** Whether the page's first row opens a turn, as `parseRows` reads it. If not, the turn its first rows belong to began on an older page. */
export const beginsAtTurn = (page: StoredTranscriptResult): boolean => usable(() => storedRow(page.rows[0], 0))?.opensTurn === true

export type RowPlace = 'before-a-compaction' | 'after-every-compaction' | 'not-on-page'

export function placeOfRow(page: StoredTranscriptResult, rowId: number): RowPlace {
  const rows: readonly unknown[] = Array.isArray(page.rows) ? page.rows : []
  for (const row of rows.toReversed()) {
    if (!isObject(row)) continue
    if (row.row_kind === 'compaction') return 'before-a-compaction'
    if (row.row_id === rowId) return 'after-every-compaction'
  }
  return 'not-on-page'
}

interface TurnInProgress {
  readonly request: string | null
  readonly handed: boolean
  readonly requestRow: number | null
  readonly began: Began | null
  readonly items: Item<'settled'>[]
  readonly rows: number[]
  reply: SettledTurn['reply']
}

/**
 * Stored rows -> settled turns, shared by `parseSnapshot` and `parseTranscript` (a transcript
 * `message` row is a `display_messages` row). A user row opens a turn, unless it is words steered
 * into the turn before it, which are an item of that turn. Assistant text, tool rows and compaction
 * rows become its items. Stored rows carry no diff, so a history tool is `done` with
 * `diffs: []`. A turn that ends in an assistant answer is `complete`. A turn with no answer is
 * `unfinished` when it is the last one, else `lost`. Every turn lists the `row_id`s its rows carry.
 * An assistant row's reasoning becomes a sealed reasoning item above its text, with no times.
 *
 * Display rows come from `tui_gateway/session_history.py:297-373`: a tool row has no `row_id`, carries
 * `content` only for write_file, patch, skill_manage and clarify, and an assistant row with no text is
 * left out, so a turn lists fewer ids than the completion receipt names.
 */
export function parseRows(rows: readonly unknown[]): Pick<HistoryPage, 'turns' | 'unfinished'> {
  const turns: TurnInProgress[] = []
  rows.forEach((value, index) => {
    const row = usable(() => storedRow(value, index))
    if (row === null) return
    if (row.opensTurn) turns.push({ request: row.text, handed: row.handed, requestRow: row.rowId, began: row.at === null ? null : { at: row.at, clock: 'hermes' }, items: [], rows: [], reply: null })
    if (row.items.length > 0 && turns.length === 0) turns.push({ request: null, handed: false, requestRow: null, began: null, items: [], rows: [], reply: null })
    const turn = turns.at(-1)
    turn?.items.push(...row.items)
    if (row.rowId !== null) turn?.rows.push(row.rowId)
    if (turn !== undefined && row.answers && row.rowId !== null) turn.reply = { rowId: row.rowId, reactions: row.reactions }
  })
  // A compaction row sits before the row it was stored on, so it can follow a turn's answer.
  const answered = (turn: TurnInProgress) => turn.items.findLast(item => item.kind !== 'notice' && item.kind !== 'reasoning')?.kind === 'text'
  const last = turns.at(-1)
  const open = last !== undefined && !answered(last) ? last : null
  return {
    turns: turns.flatMap((turn, index): SettledTurn[] => turn === open ? [] : [{
      id: `stored:${turn.rows[0] ?? `@${index}`}` as TurnId,
      request: turn.request === null ? null : { text: turn.request, inputId: null, rowId: turn.requestRow, attachments: [], ...(turn.handed ? HANDED : {}) },
      began: turn.began,
      items: turn.items,
      outcome: answered(turn) ? COMPLETE : LOST,
      rows: turn.rows,
      tokens: null,
      reply: answered(turn) ? turn.reply : null
    }]),
    unfinished: open === null ? null : { request: open.request, ...(open.handed ? HANDED : {}), began: open.began, items: open.items, rows: open.rows }
  }
}

const HANDED = { handed: true } as const

type ToolArgs = { readonly [key: string]: Json }
type Called = { readonly name: string; readonly args: ToolArgs }

/**
 * A tool reached through Hermes's tool search is stored as a `tool_call` row holding `args.calls`, each `{name, arguments}`. A live `tool.start` names the tool itself for a built-in one and keeps the wrapper for a connector tool (`agent/tool_executor.py`).
 * Hermes also accepts a bare `{name, arguments}`, and `calls` as one object or a JSON string (`normalize_tool_call_entries`, `tools/tool_search_validation.py`).
 */
function bridgedCalls(args: ToolArgs): readonly Called[] | null {
  const given = args['calls'] ?? (args['name'] === undefined ? null : [{ name: args['name'], arguments: args['arguments'] ?? null }])
  const parsed = typeof given === 'string' ? jsonOf(given) : given
  const calls = isJsonObject(parsed) ? [parsed] : parsed
  if (!Array.isArray(calls) || calls.length === 0) return null
  const read = calls.map((call): Called | null => {
    if (!isJsonObject(call) || typeof call['name'] !== 'string' || call['name'].trim() === '') return null
    const callArgs = argumentsOf(call['arguments'])
    return isJsonObject(callArgs) ? { name: call['name'].trim(), args: callArgs } : null
  })
  return read.every(call => call !== null) ? read : null
}

/** Hermes accepts `arguments` as an object, a JSON string, or empty for none (`tools/tool_search_validation.py`). */
function argumentsOf(given: Json | undefined): Json | undefined {
  if (given === undefined || given === null || (typeof given === 'string' && given.trim() === '')) return {}
  return typeof given === 'string' ? jsonOf(given) : given
}

function jsonOf(text: string): Json | undefined {
  try {
    return JSON.parse(text) as Json
  } catch {
    return undefined
  }
}

function storedRow(value: unknown, index: number) {
  const row = fields<StoredTranscriptRow>(value)
  const role = row.optStr('role')
  const text = row.optStr('text') ?? ''
  // A handoff carries the id of the row it was stored on, which is the compacted chat's continuation, not the turn before it
  // (gateway/session_transcript_rows.py:25-31).
  const handoff = row.optStr('row_kind') === 'compaction'
  const rowId = handoff ? null : row.optInt('row_id')
  const seconds = row.optNum('timestamp')
  const at = seconds !== null && seconds > 0 ? Math.round(seconds * 1000) : null
  // Words steered into a turn are stored as a user row of their own, among the turn's rows (agent/prompt_builder.py:585-592).
  const steers = role === 'user' && row.optStr('display_kind') === 'steer'
  // What Hermes put into the chat itself, such as a message handed over by `bot_relay.deliver` (gateway/response_filters.py:203).
  const handed = role === 'user' && row.optStr('display_kind') === 'internal_notification'
  const items = ((): Item<'settled'>[] => {
    if (handoff) return [{ kind: 'notice', what: 'said', tone: 'info', text }]
    if (steers) return [{ kind: 'steer', text }]
    if (role === 'assistant') {
      const reasoning = row.optStr('reasoning') ?? ''
      return [
        ...(reasoning.trim() === '' ? [] : [{ kind: 'reasoning', text: reasoning, sealed: true, startedAt: null, endedAt: null } as const]),
        ...(text.trim() === '' ? [] : [{ kind: 'text', markdown: text, sealed: true } as const])
      ]
    }
    if (role !== 'tool') return []
    const args = row.raw('args') ?? {}
    if (!isJsonObject(args)) throw new Unusable()
    const content = row.raw('content')
    const id = row.optStr('tool_call_id') || `stored-tool:${index}`
    const name = row.optStr('name') || 'tool'
    const called = (name === 'tool_call' ? bridgedCalls(args) : null) ?? [{ name, args }]
    const result = content === undefined || called.length > 1 ? NO_RESULT : parseToolResult(content, null, false)
    return called.map((call, at, calls): Item<'settled'> => ({
      kind: 'tool',
      id: (calls.length === 1 ? id : `${id}:${at}`) as ToolId,
      name: call.name,
      args: call.args,
      status: { s: 'done', durationS: null, diffs: [], image: null, result }
    }))
  })()
  const metadata = row.raw('display_metadata')
  return {
    opensTurn: role === 'user' && !steers, handed, text, rowId, at, items,
    answers: role === 'assistant' && text.trim() !== '',
    reactions: parseReactions(isObject(metadata) ? metadata.reactions : undefined)
  }
}

/** `display_metadata.reactions` of a stored row, and the list `message.react` answers (persistence/sqlite/conversation/_store/messages.py:450-472). */
export function parseReactions(raw: unknown): readonly Reaction[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((value): Reaction[] => {
    const reaction = usable(() => fields<MessageReaction>(value))
    const emoji = reaction?.optStr('emoji')?.trim() ?? ''
    const by = reaction?.optStr('author')
    return emoji !== '' && (by === 'user' || by === 'agent') ? [{ emoji, by }] : []
  })
}

/**
 * Sources of chats a job runs rather than a person, which Hermes Desktop also leaves out of its chat list
 * (apps/desktop/src/app/session/hooks/use-session-list-actions.ts:74). Hermes refuses a send into a
 * scheduled job's chat (gateway/session_cron.py:292-305).
 */
const JOB_SOURCES: ReadonlySet<string | null> = new Set(['acp', 'cron', 'kanban', 'oneshot', 'subagent', 'tool'])

export function parseUserChats(rows: readonly CanonicalSessionListRow[]): Omit<SidebarRow, 'badge' | 'botChat'>[] {
  return rows.filter(row => !JOB_SOURCES.has(row.source)).map(row => {
    const seconds = row.last_active_at ?? row.started_at
    return {
      id: row.session_id as SessionId,
      title: row.title,
      preview: row.preview || null,
      lastActiveAt: seconds === null ? null : Math.round(seconds * 1000),
      pinned: row.pinned === true
    }
  })
}

/** `_branched_from` is on every row (tui_gateway/methods_projects.py:342), and is no key of the generated contract. */
type TreeSession = ProjectTreeSession & { _branched_from?: string | null }

/**
 * A chat is a version of its parent only when `_branched_from` names that parent, which a branch writes
 * (persistence/sqlite/authority/_mutation_publish.py:124).
 */
export function parseTreeRows(reply: ProjectsTreeResult): TreeRow[] | null {
  return usable(() => {
    const listed = (held: readonly unknown[] | null): readonly unknown[] => held ?? []
    const rows = new Map<SessionId, TreeRow>()
    for (const node of fields<ProjectsTreeResult>(reply).optList('projects') ?? []) {
      const project = fields<ProjectTreeNode>(node)
      const lanes = listed(project.optList('repos')).flatMap(repo => listed(fields<ProjectTreeRepo>(repo).optList('groups')))
      for (const value of [...listed(project.optList('previewSessions')), ...lanes.flatMap(lane => listed(fields<ProjectTreeLane>(lane).optList('sessions')))]) {
        const row = fields<TreeSession>(value)
        const id = row.str('id') as SessionId
        if (id === '' || row.optBool('archived') === true || rows.has(id)) continue
        const branchedFrom = row.optStr('_branched_from')
        const parent = branchedFrom !== null && branchedFrom !== '' && branchedFrom !== id && branchedFrom === row.optStr('parent_session_id') ? branchedFrom as SessionId : null
        rows.set(id, { id, parent, startedAt: row.optNum('started_at') ?? 0 })
      }
    }
    return [...rows.values()]
  })
}

/** `sessionIds` lists every chat a project holds (tui_gateway/project_tree.py:364-367), and is no key of the generated contract. */
type TreeNode = ProjectTreeNode & { sessionIds?: string[] }

/** Home is `isNoProject`, and a project Hermes made from a folder its chats work in is `isAuto` (tui_gateway/project_tree.py:348-367). */
function projectOf(value: unknown): Project {
  const node = fields<TreeNode>(value)
  const id = node.str('id')
  if (id === '') throw new Unusable()
  const kind = node.optBool('isNoProject') === true ? 'home' : node.optBool('isAuto') === true ? 'found' : 'made'
  const previews = (node.optList('previewSessions') ?? []).map(row => fields<ProjectTreeSession>(row).str('id'))
  const listed = node.optList('sessionIds')
  const chats = [...new Set((listed === null ? previews : listed.filter(isString)).filter(chat => chat !== ''))] as SessionId[]
  const path = node.optStr('path')
  return {
    id: id as ProjectId, name: node.optStr('label') || id, kind, folder: kind === 'home' || path === null || path === '' ? null : path,
    chatCount: node.optInt('sessionCount') ?? chats.length, chats
  }
}

/** Home leads the list when it holds a chat (tui_gateway/project_tree.py:496-499). */
export function parseProjects(reply: ProjectsTreeResult): readonly Project[] | null {
  return usable(() => (fields<ProjectsTreeResult>(reply).optList('projects') ?? []).map(projectOf))
}

function projectChatOf(value: unknown): ProjectChat | null {
  const row = fields<ProjectTreeSession>(value)
  const id = row.str('id')
  if (id === '' || row.optBool('archived') === true) return null
  const seconds = row.optNum('last_active') ?? row.optNum('started_at')
  return { id: id as SessionId, title: row.optStr('title') ?? '', preview: row.optStr('preview') || null, lastActiveAt: seconds === null ? null : Math.round(seconds * 1000) }
}

/**
 * A project's chats by the folder they work in: each lane of each repo (tui_gateway/project_tree.py:400-412), merged by
 * folder, newest chat first. `gone`: Hermes no longer has the project. null: an answer Highwing can't read.
 */
export function parseProjectChats(reply: ProjectsProjectSessionsResult): readonly FolderChats[] | 'gone' | null {
  return usable(() => {
    const project = fields<ProjectsProjectSessionsResult>(reply).optObj('project')
    if (project === null) return 'gone'
    const folders = new Map<string | null, ProjectChat[]>()
    for (const repo of fields<ProjectTreeNode>(project).optList('repos') ?? []) {
      const held = fields<ProjectTreeRepo>(repo)
      for (const lane of held.optList('groups') ?? []) {
        const group = fields<ProjectTreeLane>(lane)
        const folder = group.optStr('path') || held.optStr('path') || null
        const chats = (group.optList('sessions') ?? []).flatMap(row => projectChatOf(row) ?? [])
        if (chats.length > 0) folders.set(folder, [...(folders.get(folder) ?? []), ...chats])
      }
    }
    const newest = (chats: readonly ProjectChat[]) => Math.max(...chats.map(chat => chat.lastActiveAt ?? 0))
    return [...folders].map(([folder, chats]) => ({ folder, chats: [...chats].sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0)) }))
      .sort((a, b) => newest(b.chats) - newest(a.chats))
  })
}

export interface StoredWords {
  readonly rowId: number | null
  readonly opensTurn: boolean
  readonly said: string | null
  readonly at: number | null
}

export function parseWords(reply: StoredTranscriptResult): { readonly rows: readonly StoredWords[]; readonly next: string | null; readonly reset: boolean } | null {
  return usable(() => {
    const page = fields<StoredTranscriptResult>(reply)
    const rows = (page.optList('rows') ?? []).flatMap((value, index): StoredWords[] => {
      const row = usable(() => storedRow(value, index))
      if (row === null) return []
      const said = (row.opensTurn || row.answers || row.items.some(item => item.kind === 'steer')) && row.text.trim() !== ''
      return [{ rowId: row.rowId, opensTurn: row.opensTurn, said: said ? row.text : null, at: row.at }]
    })
    return { rows, next: page.optStr('next_cursor'), reset: page.optBool('reset') === true }
  })
}

/** The two tools whose stored row keeps its result, which names every file it wrote as an absolute path (tools/file_tools.py:936-952, :1044-1052). */
const WRITING_TOOLS: ReadonlySet<string> = new Set(['write_file', 'patch'])
/** POSIX, a drive, or UNC. A relative path is dropped: a stored chat says nothing it is relative to. */
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/

/** One stored row as the Library reads it. A row that made nothing still gives its time, which the rows after it may take. */
export interface StoredMade { readonly at: number | null; readonly wrote: readonly string[]; readonly said: string | null }

function wroteIn(row: ReturnType<typeof fields<StoredTranscriptRow>>): readonly string[] {
  if (row.optStr('role') !== 'tool' || !WRITING_TOOLS.has(row.optStr('name') ?? '')) return []
  const content = row.raw('content')
  const result = typeof content === 'string' ? decodedJson(content) : content
  // Hermes reports a failed write with `error` set, and names no file it modified (tools/file_tools.py:941).
  if (!isObject(result) || Boolean(result.error)) return []
  const paths = isStrings(result.files_modified) ? result.files_modified : isString(result.resolved_path) ? [result.resolved_path] : []
  return paths.filter(path => ABSOLUTE_PATH.test(path))
}

export function parseMade(reply: StoredTranscriptResult): { readonly rows: readonly StoredMade[]; readonly next: string | null; readonly reset: boolean } | null {
  return usable(() => {
    const page = fields<StoredTranscriptResult>(reply)
    const rows = (page.optList('rows') ?? []).flatMap((value): StoredMade[] => {
      const row = usable(() => fields<StoredTranscriptRow>(value))
      if (row === null) return []
      const seconds = row.optNum('timestamp')
      const text = row.optStr('text') ?? ''
      return [{
        at: seconds !== null && seconds > 0 ? Math.round(seconds * 1000) : null,
        wrote: wroteIn(row),
        said: row.optStr('role') === 'assistant' && text.trim() !== '' ? text : null
      }]
    })
    return { rows, next: page.optStr('next_cursor'), reset: page.optBool('reset') === true }
  })
}

export function parseSaid(reply: StoredTranscriptResult): { readonly said: readonly Said[]; readonly next: string | null; readonly reset: boolean } | null {
  return usable(() => {
    const page = fields<StoredTranscriptResult>(reply)
    const said = (page.optList('rows') ?? []).map((value): Said => {
      const row = fields<StoredTranscriptRow>(value)
      const [role, kind] = [row.str('role'), row.str('row_kind')]
      const key = JSON.stringify([role, kind, row.optStr('text'), row.raw('content') ?? null, row.optStr('tool_call_id'), row.optStr('name'), row.raw('args') ?? null])
      return { user: role === 'user' && kind === 'message', rowId: row.optInt('row_id'), key }
    })
    return { said, next: page.optStr('next_cursor'), reset: page.optBool('reset') === true }
  })
}

const words = (raw: unknown): string | null => (isString(raw) && raw.trim() !== '' ? raw.trim() : null)

type ProfileRow = Obj & { readonly name: string }

const profileRows = (reply: CanonicalProfilesResult): readonly ProfileRow[] =>
  (isObject(reply) && Array.isArray(reply.profiles) ? reply.profiles as readonly unknown[] : []).filter((row): row is ProfileRow => isObject(row) && isString(row.name) && row.name.trim() !== '')

/** The shape Hermes's Bots plugin writes: `BotMeta` in apps/desktop/src/plugins/hermes-bots/types.ts. */
const botMetaOf = (row: ProfileRow): Obj => (isObject(row.ui_meta) && isObject(row.ui_meta['hermes-bots']) ? row.ui_meta['hermes-bots'] : {})

const shownNameOf = (row: ProfileRow): string => words(botMetaOf(row).title) ?? words(row.display_name) ?? row.name

export function parseBots(reply: CanonicalProfilesResult): readonly BotFacts[] {
  const seen = new Set<string>()
  return profileRows(reply).flatMap((row): BotFacts[] => {
    if (seen.has(row.name)) return []
    seen.add(row.name)
    const meta = botMetaOf(row)
    // A row previews the chat a click opens, as Hermes's own bot row does (hermes-bots/bot-row.tsx:144).
    const session = isObject(row.canonical_session) ? row.canonical_session : row.last_session
    return [{
      id: row.name as BotId,
      name: shownNameOf(row),
      isDefault: row.is_default === true,
      section: words(meta.sectionName),
      preview: isObject(session) ? words(session.preview) : null,
      description: words(row.description),
      chat: isObject(row.canonical_session) ? titledId(row.canonical_session) : null,
      picture: row.has_avatar === true,
      pinned: meta.pinned === true,
      hidden: meta.hidden === true
    }]
  })
}

/**
 * The Bots plugin's record of one bot, which a rename writes back whole, since Hermes replaces a `ui_meta` key whole
 * (tui_gateway/methods_profiles.py:524-528). `revision` is null for a Hermes whose rows carry no `ui_meta_revisions`,
 * which predates the per-key check.
 */
/** The bot whose profile lives at `home`, as `profile_name_for_home` matches a home to a profile (hermes_constants.py:374-394). null: none does. */
export function parseBotAt(reply: CanonicalProfilesResult, home: string): BotId | null {
  const trimmed = (path: string) => path.replace(/\/+$/, '')
  const row = profileRows(reply).find(held => isString(held.path) && trimmed(held.path) === trimmed(home))
  return row === undefined ? null : row.name as BotId
}

export function parseBotRecord(reply: CanonicalProfilesResult, bot: BotId): { readonly name: string; readonly meta: Obj; readonly revision: number | null } | null {
  const row = profileRows(reply).find(held => held.name === bot)
  if (row === undefined) return null
  const revisions = row.ui_meta_revisions
  const revision = isObject(revisions) ? (Number.isInteger(revisions['hermes-bots']) ? Math.max(0, revisions['hermes-bots'] as number) : 0) : null
  return { name: shownNameOf(row), meta: botMetaOf(row), revision }
}

export function parseDetails(described: ProfilesDescribeResult, listed: CanonicalProfilesResult, bot: BotId): BotDetails | null {
  const record = parseBotRecord(listed, bot)
  if (record === null) return null
  const text = (raw: unknown) => (isString(raw) ? raw : '')
  return { bot, name: record.name, description: text(described.description), persona: text(described.soul), revision: record.revision }
}

/**
 * What a `profiles.configure` did with the sections sent. A clash wrote nothing of `ui_meta`; the other
 * sections are applied each on its own (tui_gateway/methods_profiles.py:387-410). `unreported`: a reply with no
 * `applied`, from a Hermes that says nothing of what it saved, as Hermes desktop reads it.
 */
export type Configured =
  | { readonly is: 'saved' }
  | { readonly is: 'clash' }
  | { readonly is: 'unsaved'; readonly sections: readonly string[] }
  | { readonly is: 'unreported' }

export function parseConfigured(reply: ProfilesConfigureResult, sent: readonly string[]): Configured {
  if (!isObject(reply) || !isObject(reply.applied)) return { is: 'unreported' }
  const applied: Obj = reply.applied
  if (isObject(applied.ui_meta_conflicts) && Object.keys(applied.ui_meta_conflicts).length > 0) return { is: 'clash' }
  const sections = sent.filter(section => applied[section] !== true)
  return sections.length === 0 ? { is: 'saved' } : { is: 'unsaved', sections }
}

/** Hermes's words asking for a second yes before it pins a costly model, or null when it saved or refused. Nothing is written while it asks (tui_gateway/methods_profiles.py:582-604). */
export const parseConfirmAsked = (reply: ProfilesConfigureResult): string | null =>
  (isObject(reply) && reply.confirm_required === true ? (isString(reply.confirm_message) && reply.confirm_message.trim() !== '' ? reply.confirm_message : CONFIRM_ASKED) : null)

const firstLine = (output: string): string => stripAnsi(output).split('\n').map(line => line.trim()).find(line => line !== '') ?? ''

const UNREAD_RUN = "Hermes couldn't run that command."

/** The words of a `hermes` command `cli.exec` ran (tui_gateway/methods_tools.py:447-466), or null when it exited 0. A blocked command says why in `hint`. */
export function parseCliFailure(reply: CliExecResult): string | null {
  if (!isObject(reply)) return UNREAD_RUN
  const output = isString(reply.output) ? reply.output : ''
  if (reply.blocked === true) return (isString(reply.hint) ? reply.hint.trim() : '') || firstLine(output) || UNREAD_RUN
  return reply.code === 0 ? null : firstLine(output) || UNREAD_RUN
}

/** `hermes config get <key> --json`: the value it printed, `absent` for a key the config doesn't hold (hermes_cli/config.py:3297-3298), or why it failed. */
export type ConfigValue = { readonly is: 'value'; readonly value: unknown } | { readonly is: 'absent' } | { readonly is: 'failed'; readonly words: string }

export function parseConfigValue(reply: CliExecResult): ConfigValue {
  const failure = parseCliFailure(reply)
  if (failure !== null) return isObject(reply) && isString(reply.output) && /^Config key not set:/m.test(stripAnsi(reply.output)) ? { is: 'absent' } : { is: 'failed', words: failure }
  // The output is stdout then stderr, and stderr may carry a notice after the JSON line (hermes_cli/config.py:3315-3323).
  const output = stripAnsi(reply.output).trim()
  for (const text of [output, ...output.split('\n').reverse()]) {
    try {
      return { is: 'value', value: JSON.parse(text) }
    } catch {
      continue
    }
  }
  return { is: 'failed', words: firstLine(output) || UNREAD_RUN }
}

export interface BackupEntry { readonly provider: string; readonly model: string; readonly asHeld: Obj }

const trimmedUrl = (raw: unknown) => (isString(raw) ? raw.trim().replace(/\/+$/, '').toLowerCase() : '')
const sameRoute = (a: BackupEntry, b: BackupEntry) =>
  a.provider === b.provider && a.model.toLowerCase() === b.model.toLowerCase() && trimmedUrl(a.asHeld.base_url) === trimmedUrl(b.asHeld.base_url)

/**
 * The models Hermes tries in order when the default fails: `fallback_providers`, then the legacy `fallback_model`, each a
 * dict or a list, and an entry that repeats an earlier one's route dropped (hermes_cli/fallback_config.py:113-152).
 */
export function parseBackupChain(providers: unknown, legacy: unknown): readonly BackupEntry[] {
  const entries = [providers, legacy].flatMap(raw => (isObject(raw) ? [raw] : Array.isArray(raw) ? raw : [])).flatMap((entry): BackupEntry[] => {
    if (!isObject(entry)) return []
    const provider = isString(entry.provider) ? entry.provider.trim() : ''
    const model = isString(entry.model) ? entry.model.trim() : ''
    return provider === '' || model === '' ? [] : [{ provider, model, asHeld: { ...entry, provider, model } }]
  })
  return entries.filter((entry, at) => entries.findIndex(other => sameRoute(other, entry)) === at)
}

/** `profiles.describe` lists every installed skill of the profile, `enabled` unless it is in the profile's disabled list. */
export const parseSkillStates = (described: ProfilesDescribeResult): readonly { readonly name: string; readonly enabled: boolean }[] =>
  (Array.isArray(described.skills) ? described.skills : []).flatMap(row => (isObject(row) && isString(row.name) && row.name !== '' ? [{ name: row.name, enabled: row.enabled !== false }] : []))

/** The SKILL.md `learning.detail` answers, or null when Hermes says it has none. */
export const parseSkillText = (reply: LearningDetailResult): string | null => (isObject(reply) && reply.ok === true && isString(reply.content) ? reply.content : null)

/** The `description:` of a SKILL.md's frontmatter as one line. A block scalar (`>` or `|`) is its indented lines joined. */
export function descriptionOf(markdown: string): string {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown)?.[1] ?? ''
  const lines = head.split(/\r?\n/)
  const at = lines.findIndex(line => line.startsWith('description:'))
  if (at < 0) return ''
  const value = (lines[at] as string).slice('description:'.length).trim()
  if (!/^[>|][+-]?$/.test(value)) return value.replace(/^(["'])(.*)\1$/, '$2')
  const block = lines.slice(at + 1)
  const end = block.findIndex(line => !/^\s/.test(line))
  return block.slice(0, end < 0 ? block.length : end).map(line => line.trim()).join(' ').trim()
}

/** `profiles.get_asset`'s picture as the data URL Hermes builds (tui_gateway/methods_profiles.py:451-465), or null for none. */
export const parsePicture = (reply: ProfilesGetAssetResult): string | null =>
  isObject(reply) && reply.found === true && isString(reply.data) && reply.data.startsWith('data:image/') ? reply.data : null

/**
 * `profiles.create`'s reply. Its `name` echoes the typed one, so the bot is the last segment of `path`,
 * the profile directory Hermes made (tui_gateway/methods_profiles.py:341-347).
 */
export function parseCreated(reply: ProfilesCreateResult): BotCreated {
  const [leaf] = isString(reply.path) ? reply.path.split(/[\\/]/).filter(segment => segment !== '').reverse() : []
  return {
    bot: (leaf ?? canonicalBotId(isString(reply.name) ? reply.name : '')) as BotId,
    warnings: Array.isArray(reply.warnings) ? reply.warnings.flatMap(warning => words(warning) ?? []) : []
  }
}

/** `image.generate` with `probe` answers `available` alone (tui_gateway/methods_images.py:69-70). */
export const parseImageProbe = (reply: ImageGenerateResult): boolean => isObject(reply) && reply.available === true

const notDrawn = (message: string): CommandOutcome<never> => ({ ok: false, refusal: { kind: 'rejected', message } })

/**
 * A picture `image.generate` drew (tui_gateway/methods_images.py:71-96). Hermes types it by the download's content type, so the
 * type is read from its bytes. `image_data` is missing when the download failed or was larger than `max_bytes`.
 */
export function parseGenerated(reply: ImageGenerateResult): CommandOutcome<string> {
  if (!isObject(reply) || reply.success !== true) return notDrawn(words(isObject(reply) ? reply.error : null) ?? "Hermes couldn't draw that picture.")
  if (!isString(reply.image_data)) return notDrawn("Hermes drew the picture but couldn't send it to Highwing.")
  const picture = pictureDataUrlOf(reply.image_data, GENERATED_MAX_BYTES)
  return picture === null ? notDrawn('Hermes drew a picture that is not a PNG, JPEG or WebP.') : { ok: true, value: picture }
}

/**
 * The drafts of `pet.generate` (tui_gateway/methods_session.py:1613-1663), in Hermes's order: each a PNG of at most 160 px a
 * side with its backdrop keyed out (tui_gateway/server.py:1737). Each is typed by its bytes and held to the size of a stored
 * picture, so what this answers `profiles.set_asset` keeps, and one that is no such picture is left out. None left is refused in words.
 */
export function parsePetDrafts(reply: PetGenerateResult): CommandOutcome<readonly [string, ...string[]]> {
  const drafts = isObject(reply) && Array.isArray(reply.drafts) ? reply.drafts.filter(isObject) : []
  if (drafts.length === 0) return notDrawn('Hermes drew no pet.')
  const [first, ...more] = drafts.flatMap(draft => pictureDataUrlOf(draft.dataUri, PICTURE_MAX_BYTES) ?? [])
  return first === undefined ? notDrawn('Hermes drew a pet that is not a PNG, JPEG or WebP of 2 MB or less.') : { ok: true, value: [first, ...more] }
}

/**
 * `pet.gallery`'s entries, each slug once, with the ones petdex hand-picks first (tui_gateway/methods_session.py:1467-1495).
 * A pet Hermes holds that petdex no longer lists has an empty `spritesheetUrl`, since Hermes reads its sheet from disk.
 */
export function parsePets(reply: PetGalleryResult): readonly PetChoice[] {
  const rows = isObject(reply) && Array.isArray(reply.pets) ? reply.pets.filter(isObject) : []
  const seen = new Set<string>()
  const listed = rows.flatMap(row => {
    const slug = words(row.slug)
    if (slug === null || !isPetSlug(slug) || seen.has(slug)) return []
    seen.add(slug)
    const url = words(row.spritesheetUrl)
    return [{ pet: { slug, name: words(row.displayName) ?? slug, url: url !== null && /^https?:\/\//.test(url) ? url : null }, curated: row.curated === true }]
  })
  return [...listed.filter(held => held.curated), ...listed.filter(held => !held.curated)].map(held => held.pet)
}

/** The token of `config.get mtime` (gateway/session_config.py:96): the config.yaml's modification time, null when the file is not there. null: the reply carries no `mtime` at all. */
export function parseConfigStamp(reply: CanonicalConfigGetResult): string | null {
  return isObject(reply) && 'mtime' in reply && (reply.mtime === null || typeof reply.mtime === 'number') ? String(reply.mtime) : null
}

const WEB_PAGE = /^https?:\/\//

const OTHER = 'Other'

const trimmed = (raw: unknown): string | null => (isString(raw) ? raw.trim() : null)

const httpsUrl = (raw: unknown): string | null => {
  const text = words(raw)
  return text !== null && URL.parse(text)?.protocol === 'https:' ? text : null
}

/** `connectors.catalog` joined to `connectors.accounts`. An account whose connector is not in the catalog is dropped. */
export function parseApps(catalog: unknown, accounts: unknown): AppsBoard {
  const rows = isObject(catalog) && Array.isArray(catalog.connectors) ? catalog.connectors.filter(isObject) : []
  const held = isObject(accounts) && Array.isArray(accounts.accounts) ? accounts.accounts.filter(isObject) : []
  const seen = new Set<string>()
  const apps = rows.flatMap(row => {
    const slug = words(row.slug)
    const name = words(row.name)
    const description = trimmed(row.description)
    const category = trimmed(row.category)
    if (slug === null || name === null || description === null || category === null || seen.has(slug)) return []
    seen.add(slug)
    const account = held.reduce<AppAccount | null>((best, entry) => {
      if (words(entry.connector) !== slug) return best
      const connectionId = words(entry.connection_id)
      const status = words(entry.status)
      if (connectionId === null || status === null) return best
      return betterAccount(best, { connectionId, standing: standingOf(status), label: words(entry.label) ?? name })
    }, null)
    return [{ slug, name, description, category: category === '' ? OTHER : category, logo: httpsUrl(row.logo_url), account }]
  })
  return { apps }
}

/** `connectors.connect` and `connectors.operation.status`. A link that is not http(s) is dropped, as the in-turn card drops it. */
export function parseSignIn(reply: unknown): AppSignIn {
  const body = isObject(reply) ? reply : {}
  const target = Array.isArray(body.targets) ? body.targets.find(isObject) : undefined
  const rawUrl = target === undefined ? null : words(target.connect_url)
  const state = target === undefined ? null : words(target.state)
  const settled = body.settled === true
  return {
    opId: words(body.op_id) ?? '',
    settled,
    url: rawUrl !== null && WEB_PAGE.test(rawUrl) ? rawUrl : null,
    standing: settled && state !== null ? standingOfTarget(state) : null
  }
}

/** `pet.thumb`'s idle frame, a PNG data URL (tui_gateway/methods_session.py:1557-1563), or null when Hermes has none. */
export const parsePetPicture = (reply: PetThumbResult): string | null => (isObject(reply) && reply.ok === true ? pictureDataUrlOf(reply.dataUri, PICTURE_MAX_BYTES) : null)

function managerStateOf(row: Obj, logins: number | null): ManagerState {
  if (row.installed === false) return { at: 'missing' }
  if (row.enabled !== true) return { at: 'off' }
  return row.unlocked === true ? { at: 'ready', logins } : { at: 'locked' }
}

export function parseBotManagers(bot: BotId, sources: VaultSourcesResult, listed: VaultListResult | null): BotManagers {
  const rows = isObject(sources) && Array.isArray(sources.sources) ? sources.sources.filter(isObject) : []
  const items = listed === null ? null : isObject(listed) && Array.isArray(listed.items) ? listed.items.filter(isObject) : []
  const loginsOf = (name: ManagerName) => (items === null ? null : items.filter(item => item.backend === name).length)
  const managers = MANAGER_NAMES.flatMap(name => {
    const row = rows.find(held => held.name === name)
    return row === undefined ? [] : [{ name, label: MANAGERS[name].label, state: managerStateOf(row, loginsOf(name)) }]
  })
  return { bot, managers }
}

/** What `mcp.servers.status` says of a server, in the words of a row. A status this table lacks reads as `idle`. */
const SERVER_STATES: { readonly [S in McpRuntimeStatus]: ServerState } = {
  connected: 'connected', connecting: 'connecting', failed: 'failed', disabled: 'off', lazy: 'idle', configured: 'idle'
}

/** A query or a fragment is where an address keeps a key, so only the host and path are kept. */
function shownAddress(url: string): string {
  const parsed = URL.parse(url)
  return parsed === null ? url.split(/[?#]/, 1)[0] as string : `${parsed.origin}${parsed.pathname}`
}

function stateOf(live: Obj | undefined, enabled: unknown): ServerState {
  if (live === undefined) return enabled === false ? 'off' : 'idle'
  if (live.needs_auth === true) return 'needs-sign-in'
  return isString(live.status) && Object.hasOwn(SERVER_STATES, live.status) ? SERVER_STATES[live.status as McpRuntimeStatus] : 'idle'
}

const serverRows = (reply: unknown): readonly Obj[] => {
  const rows: unknown = isObject(reply) ? reply.servers : undefined
  return Array.isArray(rows) ? rows.filter(isObject) : []
}

/**
 * A bot's tool servers: `mcp.servers.list` names and describes them, and `mcp.servers.status` says how each runs
 * (tui_gateway/methods_tools.py:1470-1495). Neither holds a header value (tui_gateway/mcp_rpc_helpers.py:32-54).
 */
export function parseToolServers(listed: McpServersListResult, status: McpServersStatusResult): readonly ToolServer[] {
  const live = new Map(serverRows(status).flatMap(row => (isString(row.name) ? [[row.name, row] as const] : [])))
  return serverRows(listed).flatMap(row => {
    const name = words(row.name)
    if (name === null) return []
    const running = live.get(name)
    const url = words(row.url)
    const where = url !== null ? shownAddress(url) : [words(row.command), ...(isStrings(row.args) ? row.args : [])].filter(part => part !== null).join(' ')
    return [{ name, where, state: stateOf(running, row.enabled), tools: running !== undefined && isCount(running.tools) ? running.tools : 0, removable: row.source !== 'plugin' }]
  })
}

/**
 * `plugins.manage` `list` (tui_gateway/methods_tools.py:1665-1702). `status` is `_plugin_status`'s word (hermes_cli/plugins_cmd.py:933-946):
 * `enabled`, `disabled` or `not enabled`, and only the first is on. A row with no name is dropped.
 */
export function parsePlugins(reply: PluginsManageResult): readonly Plugin[] {
  const rows: unknown = isObject(reply) ? reply.plugins : undefined
  return (Array.isArray(rows) ? rows.filter(isObject) : []).flatMap(row => {
    const name = words(row.name)
    if (name === null) return []
    return [{ name, key: words(row.key) ?? name, version: trimmed(row.version) ?? '', description: trimmed(row.description) ?? '', source: trimmed(row.source) ?? '', enabled: row.status === 'enabled', catalogName: words(row.catalog_name) }]
  })
}

export const parseRestartNeeded = (reply: PluginsManageResult): boolean => isObject(reply) && reply.restart_required === true

/**
 * `plugins.manage` `install` of a catalog entry (tui_gateway/methods_tools.py:1772-1786). Hermes refuses a failed install with error 5026, so
 * `ok: false` here is only a reply that says so without the error. `plugin_name` is the name Hermes installed it under, `asked` when it gives none.
 */
export function parsePluginInstalled(reply: PluginsManageResult, asked: string): CommandOutcome<PluginInstalled> {
  if (!isObject(reply) || reply.ok !== true) return { ok: false, refusal: { kind: 'rejected', message: (isObject(reply) ? words(reply.error) : null) ?? `Hermes didn't install ${asked}.` } }
  const named = (raw: unknown) => (isStrings(raw) ? raw.flatMap(item => words(item) ?? []) : [])
  return {
    ok: true,
    value: { name: words(reply.plugin_name) ?? asked, enabled: reply.enabled === true, restartRequired: reply.restart_required === true, missingEnv: named(reply.missing_env), warnings: named(reply.warnings) }
  }
}

/**
 * `tools.list` (tui_gateway/methods_tools.py:234-247). Hermes reads the chat's toolsets, or the launch profile's when it holds no
 * such session, and a profile that names no toolsets has every one on. A row with no name is dropped, and a blank tool name with it.
 */
export function parseToolsets(reply: ToolsetsListResult): readonly Toolset[] {
  const rows: unknown = isObject(reply) ? reply.toolsets : undefined
  return (Array.isArray(rows) ? rows.filter(isObject) : []).flatMap(row => {
    const name = words(row.name)
    if (name === null) return []
    const tools = (Array.isArray(row.tools) ? row.tools : []).flatMap(tool => words(tool) ?? [])
    return [{ name, label: name, place: null, description: trimmed(row.description) ?? '', tools, toolCount: isCount(row.tool_count) ? row.tool_count : tools.length, enabled: row.enabled === true }]
  })
}

const REASON_MAX = 200

/** `mcp.servers.test`'s answer (tui_gateway/methods_tools.py:1566-1590). Only a server with `auth: oauth` says `oauth_needed`, which Highwing never sets, so a server that wants a sign-in usually fails with its own words. */
export function parseTested(reply: McpServersTestResult): Tested {
  const said: Obj = isObject(reply) ? reply : {}
  if (said.ok === true) return { ok: true, tools: (Array.isArray(said.tools) ? said.tools.filter(isObject) : []).flatMap(tool => words(tool.name) ?? []) }
  if (said.oauth_needed === true) return { ok: false, why: 'sign-in' }
  const reason = words(said.error)?.split('\n', 1)[0]?.trim()
  return { ok: false, why: 'failed', reason: reason === undefined || reason === '' ? 'Hermes got no answer from it.' : reason.slice(0, REASON_MAX) }
}

/** A target that is not running answers with one of these, as a refusal or in a failed receipt (tui_gateway/methods_bot_relay.py:122). */
const NOT_RUNNING: ReadonlySet<string> = new Set(['runtime_unavailable', 'runtime_offline'])

/** What to say when `name` never got the message because of `reason`, or null for a reason with no words of its own. */
export function undeliveredWords(reason: string | null, name: string): string | null {
  if (reason === 'unknown_profile') return `${name} isn't on this Hermes any more, so it didn't get your message.`
  return NOT_RUNNING.has(reason ?? '') ? `${name} is offline, so it didn't get your message.` : null
}

const RECEIPT_WORDS: { readonly [status: string]: (name: string, receipt: Obj) => RelayState } = {
  /** Admitted, its turn not ended yet (`_admission_outcome`, gateway/session_bot.py:426), or failed with its one retry still owed (`_delivery_result`). */
  queued: () => ({ s: 'waiting' }),
  claimed: () => ({ s: 'waiting' }),
  settled: (name, { reply }) => (isString(reply) && reply.trim() !== '' ? { s: 'answered', reply } : { s: 'failed', words: `${name} sent back an empty reply.` }),
  failed: (name, { error, reason }) => {
    const said = words(error) ?? words(reason)
    return { s: 'failed', words: undeliveredWords(words(reason), name) ?? undeliveredWords(words(error), name) ?? (said === null ? `${name} couldn't answer.` : `${name} couldn't answer: ${said}`) }
  },
  cancelled: name => ({ s: 'failed', words: `${name}'s turn was stopped before it answered.` })
}

/** The receipt of `bot_relay.deliver` as the answer of `name`: `waiting` while Hermes still owes one. Any status Highwing does not know is final and carries no answer. */
export function parseDelivery(reply: CanonicalBotDeliverResult, name: string): RelayState {
  const receipt: Obj = isObject(reply) ? reply : {}
  const read = isString(receipt.status) && Object.hasOwn(RECEIPT_WORDS, receipt.status) ? RECEIPT_WORDS[receipt.status] : undefined
  return read?.(name, receipt) ?? { s: 'failed', words: `${name} got your message, but Hermes didn't pass back an answer.` }
}

/** The session a Bot Chat is now: `resolved_id` once a compression moved it, as Hermes's Bots plugin opens it (hermes-bots/canonical-chat.ts:530). */
const titledId = (row: Obj): SessionId | null => (words(row.resolved_id) ?? words(row.id)) as SessionId | null

/** The chat a `branch` made, as the receipt names it (persistence/sqlite/authority/_mutation_publish.py:152). null: the reply names none. */
export function parseBranched(reply: SessionMutateResult): SessionId | null {
  return (isObject(reply) ? words(reply.branched_session_id) : null) as SessionId | null
}

export function parseChatPage(reply: CanonicalListResult): { readonly chats: readonly Omit<SidebarRow, 'badge' | 'botChat'>[]; readonly next: string | null } {
  return { chats: parseUserChats(reply.sessions), next: reply.sessions.length === 0 ? null : reply.next_cursor ?? null }
}

export function parseListPage(reply: CanonicalListResult): { readonly sessions: readonly SessionId[]; readonly next: string | null } {
  const rows: readonly unknown[] = isObject(reply) && Array.isArray(reply.sessions) ? reply.sessions : []
  const sessions = rows.flatMap(row => (isObject(row) && isString(row.session_id) ? [row.session_id as SessionId] : []))
  return { sessions, next: isObject(reply) ? words(reply.next_cursor) : null }
}

/** The reply to `session.list {title}`: the one session with that title (gateway/session_controls.py:617-638), or null. */
export function parseTitled(reply: CanonicalListResult): SessionId | null {
  const [row]: readonly unknown[] = isObject(reply) && Array.isArray(reply.sessions) ? reply.sessions : []
  return isObject(row) ? titledId(row) : null
}

const CANCEL_WHY: { readonly [reason: string]: CloseWhy } = {
  resolved: 'resolved', timeout: 'timeout', interrupted: 'interrupted', shutdown: 'withdrawn', session_closed: 'withdrawn'
}

/** `SettleReason` in Hermes's tools/connectors/contract.py. */
const SETTLED_BY: { readonly [reason: string]: CloseWhy } = { all_resolved: 'done', continue: 'done', deadline: 'timeout', interrupt: 'interrupted' }

const CONNECT = 'connection.request'
/** The sudo password for a screen's install, asked of the connection that started it and of no session (tui_gateway/methods_display.py:207-211). */
export const SCREEN_SUDO = 'display.install.sudo'

type Card = (params: Obj) => Pick<CardRequest, 'ask' | 'waitS'>

export const REQUESTS: { readonly [method: string]: Card } = {
  /** `SUDO_TIMEOUT_S`, gateway/session_sudo_prompt.py:19. The command is redacted by Hermes. */
  sudo: params => ({ waitS: 120, ask: { kind: 'secret', for: { is: 'sudo', command: stripAnsi(fields<SudoRequestParams>(params).optStr('command') ?? '') } } }),
  /** `SECRET_TIMEOUT_S`, gateway/session_secret_prompt.py:19 */
  secret: params => {
    const p = fields<SecretRequestParams>(params)
    return { waitS: 120, ask: { kind: 'secret', for: { is: 'env', name: p.str('env_var'), prompt: stripAnsi(p.str('prompt')) } } }
  },
  /** `UNLOCK_TIMEOUT_S`, `SAVE_LOGIN_TIMEOUT_S` and `CODE_TIMEOUT_S`, gateway/session_vault_prompt.py:22-24 */
  'vault.unlock_prompt': params => {
    const p = fields<VaultUnlockRequestParams>(params)
    return { waitS: 120, ask: { kind: 'secret', for: { is: 'vault', backend: p.str('backend'), name: p.str('display_name') } } }
  },
  'vault.save_login': params => {
    const p = fields<VaultSaveLoginRequestParams>(params)
    return { waitS: 180, ask: { kind: 'secret', for: { is: 'login', site: p.str('site'), origin: p.str('origin') } } }
  },
  'vault.code': params => {
    const p = fields<VaultCodeRequestParams>(params)
    return { waitS: 180, ask: { kind: 'secret', for: { is: 'code', site: p.optStr('site') || null, hint: p.optStr('hint') || null } } }
  },
  /**
   * The clarify tool's batch (gateway/session_clarify_batch.py) and a plugin command's choice, which
   * is one question `q0` (gateway/plugin_command_choice.py:71-78). Hermes waits its `clarify_timeout`
   * config for both (tools/clarify_gateway.py:294-301), which no frame carries.
   */
  clarify: params => {
    const p = fields<ClarifyRequestParams>(params)
    const questions = (p.optList('questions') ?? []).map(questionOf)
    if (questions.length === 0) throw new Unusable()
    const locked = p.optObj('answers') ?? {}
    const answers = Object.fromEntries(questions.flatMap(question => (question.id in locked ? [[question.id, answerOf(locked[question.id], question.multi)]] : [])))
    return { waitS: null, ask: { kind: 'questions', questions, answers } }
  },
  /** `timeout_seconds` is the operation's whole wait, counted from when it opened (tools/connectors/operation.py:270-281). */
  [CONNECT]: params => {
    const p = fields<ConnectionRequestPayload & ConnectionUpdatePayload>(params)
    const display = p.optObj('display')
    return {
      waitS: p.optNum('timeout_seconds'),
      ask: {
        kind: 'connect',
        rev: p.int('seq'),
        targets: (p.optList('targets') ?? []).flatMap(target => usable(() => targetOf(target)) ?? []),
        suggested: display === null ? [] : fields<ConnectionDisplay>(display).strs('suggested')
      }
    }
  }
}

function questionOf(value: unknown): Question {
  const q = fields<ClarifyQuestion>(value)
  return { id: q.str('qid'), text: stripAnsi(q.str('question')), choices: q.optList('choices')?.filter(isString) ?? [], multi: q.optBool('multi_select') ?? false }
}

/** A locked answer as Hermes holds it: null for skipped, else one string, which for several picks is a JSON array of labels (tools/clarify_tool.py:36-47). */
function answerOf(raw: unknown, multi: boolean): Answer {
  if (!isString(raw)) return null
  if (!multi) return [raw]
  try {
    const picks: unknown = JSON.parse(raw)
    return isStrings(picks) ? picks : [raw]
  } catch {
    return [raw]
  }
}

const TARGET_KINDS: readonly string[] = ['connector', 'mcp', 'plugin', 'skill'] satisfies ConnectTarget['kind'][]
const TARGET_ACTIONS: readonly string[] = ['authorize', 'connect', 'enable', 'install', 'reconnect'] satisfies ConnectTarget['action'][]
/** `TargetState` in Hermes's tools/connectors/contract.py. */
const TARGET_STATES: { readonly [state: string]: ConnectTarget['state'] } = {
  pending: 'pending', initiated: 'started', connected: 'connected', skipped: 'skipped', failed: 'failed', expired: 'expired', not_connected: 'not-connected'
}
const WEB_LINK = /^https?:\/\//i

function targetOf(value: unknown): ConnectTarget {
  const t = fields<ConnectionOperationTarget>(value)
  const kind = t.str('kind')
  const action = t.str('action')
  const state = TARGET_STATES[t.str('state')]
  if (!TARGET_KINDS.includes(kind) || !TARGET_ACTIONS.includes(action) || state === undefined) throw new Unusable()
  const url = t.optStr('connect_url')
  return {
    name: t.str('name'),
    kind: kind as ConnectTarget['kind'],
    action: action as ConnectTarget['action'],
    state,
    resolved: t.optBool('resolved') ?? false,
    detail: t.optStr('detail') || null,
    instructions: t.optStr('instructions') || null,
    url: url !== null && WEB_LINK.test(url) ? url : null,
    fields: (t.optList('required_env') ?? []).map(value => {
      const field = fields<ConnectionTargetEnvField>(value)
      return { name: field.str('name'), prompt: field.optStr('prompt') || null, required: field.optBool('required') ?? false, secret: field.optBool('secret') ?? false, initial: field.optStr('default') ?? '' }
    })
  }
}

function connectCard(payload: Obj, envelope: Obj): CardRequest {
  const id = fields<ConnectionRequestPayload>(payload).str('op_id')
  const request = parseServerRequest({ id, method: CONNECT, params: { ...payload, session_id: envelope.session_id } })
  if (request.kind !== 'card') throw new Unusable()
  return request
}

/**
 * A server-to-client request frame, an `open_requests` entry of a snapshot, or a connector card. Its
 * params carry the session (`gateway/session_server_requests.py:175`).
 */
export function parseServerRequest(request: { readonly id: string; readonly method: string; readonly params: unknown }): ServerRequest {
  const { method, params } = request
  const requestId = request.id as RequestId
  const named = isObject(params) ? params.session_id : undefined
  const sessionId = typeof named === 'string' && named !== '' ? named as SessionId : null
  if (method === SCREEN_SUDO) {
    const key = usable(() => fields<DisplayInstallSudoParams>(params).str('profile_key'))
    return key === null ? { kind: 'unusable', requestId, method } : { kind: 'screen', requestId, key }
  }
  const card = Object.hasOwn(REQUESTS, method) ? REQUESTS[method] : undefined
  if (card === undefined) return { kind: 'bridge', requestId, sessionId, method }
  const parsed = isObject(params) ? usable(() => card(params)) : null
  return sessionId === null || parsed === null ? { kind: 'unusable', requestId, method } : { kind: 'card', requestId, sessionId, method, ...parsed }
}

function diffLineKind(line: string): FileDiff['lines'][number]['t'] | null {
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('-')) return 'del'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith(' ')) return 'ctx'
  return null
}

const FILE_HEADER = /^(.+) → (.+)$/
const PATCH_NOTE = /^# (?:Moved|Deleted): /

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/

function hunksAreWhole(lines: FileDiff['lines']): boolean {
  let left = { old: 0, new: 0 }
  let hunks = 0
  for (const line of lines) {
    if (line.t === 'hunk') {
      const header = HUNK_HEADER.exec(line.text)
      if (header === null || left.old !== 0 || left.new !== 0) return false
      left = { old: Number(header[1] ?? 1), new: Number(header[2] ?? 1) }
      hunks++
    } else {
      if (line.t !== 'add') left.old--
      if (line.t !== 'del') left.new--
    }
  }
  return hunks > 0 && left.old === 0 && left.new === 0
}

/**
 * Hermes's `inline_diff`: ANSI-coloured, with a "review diff" banner and an "a/x → b/x" line per file
 * (`agent/display.py:746-790`). Lines before the first file header and lines with no diff prefix are dropped.
 * Hermes ends a capped diff with an "omitted" summary line, so a last line that is not part of a diff marks the
 * file before it cut. The patch tool's own `# Moved:` and `# Deleted:` notes are not a summary.
 */
export function parseInlineDiff(raw: string): FileDiff[] {
  const files: { path: string; deletesFile: boolean; lines: FileDiff['lines'][number][] }[] = []
  let summarized = false
  for (const line of stripAnsi(raw).split('\n')) {
    if (line === '') continue
    const t = diffLineKind(line)
    const header = t === null ? FILE_HEADER.exec(line) : null
    summarized = t === null && header === null && files.length > 0 && !PATCH_NOTE.test(line)
    if (header !== null) {
      const [, from = '', to = ''] = header
      files.push({ path: (to === '/dev/null' ? from : to).replace(/^[ab]\//, ''), deletesFile: to === '/dev/null', lines: [] })
    } else if (t !== null) {
      files.at(-1)?.lines.push({ t, text: t === 'hunk' ? line : line.slice(1) })
    }
  }
  return files.map(({ path, deletesFile, lines }, index) => ({
    path,
    createsFile: lines.find(line => line.t === 'hunk')?.text.startsWith('@@ -0,0') ?? false,
    deletesFile,
    cut: (summarized && index === files.length - 1) || !hunksAreWhole(lines),
    added: lines.filter(line => line.t === 'add').length,
    removed: lines.filter(line => line.t === 'del').length,
    lines
  }))
}

/**
 * `{output, exit_code, error}` -> command; a string -> text; other JSON -> pretty-printed text. Caps at 256 kB.
 * The gateway sends `result` as a JSON string (`gateway/session_tool_events.py:25-30`), so a string
 * holding a JSON object or array is read as that value. `resultText` is Hermes's own rendering under /verbose.
 */
export function parseToolResult(result: unknown, resultText: string | null, isError: boolean): ToolResult {
  const value = typeof result === 'string' ? decodedJson(result) ?? result : result
  if (isObject(value) && typeof value.output === 'string' && 'exit_code' in value) {
    const { text, clipped } = clip(value.output)
    return { kind: 'command', output: text, exitCode: Number.isSafeInteger(value.exit_code) ? value.exit_code as number : null, clipped }
  }
  const multimodal = multimodalResult(value, isError)
  if (multimodal !== undefined) return multimodal
  const failure = failureMessage(resultText === null ? value : decodedJson(resultText), isError)
  if (failure !== null) return { kind: 'text', isError: true, ...clip(withoutImageData(failure)) }
  const shown = resultText ?? (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value, null, 2))
  if (shown === '') return NO_RESULT
  const { text, clipped } = clip(withoutImageData(shown))
  return { kind: 'text', text, isError, clipped }
}

const BARE_FAILURE_KEYS = new Set(['error', 'hint', 'action', 'code', 'ok', 'success', 'truncated'])

/** A failed result carries its message under `error`, and often a `hint` and a few small keys (`tools/computer_use/tool.py`). */
function failureMessage(value: unknown, isError: boolean): string | null {
  if (!isObject(value) || typeof value.error !== 'string' || value.error === '') return null
  const keys = Object.keys(value)
  if (isError ? !keys.every(key => BARE_FAILURE_KEYS.has(key)) : keys.length !== 1) return null
  const hint = typeof value.hint === 'string' && value.hint !== '' ? value.hint : null
  return hint === null ? value.error : `${value.error}\n${hint}`
}

/**
 * A `_multimodal` result (`tools/computer_use/tool.py`) reads as its `text_summary`. Past 64 KiB the gateway sends
 * `{output, truncated: true}` holding the first 32 KiB of that JSON (`gateway/session_tool_events.py:25-30`), whose first text item is the summary.
 */
function multimodalResult(value: unknown, isError: boolean): ToolResult | undefined {
  if (!isObject(value)) return undefined
  const said = (summary: string): ToolResult => (summary.trim() === '' ? NO_RESULT : { kind: 'text', text: summary.trim(), isError, clipped: 0 })
  if (value['_multimodal'] === true) {
    if (typeof value['text_summary'] === 'string' && value['text_summary'] !== '') return said(value['text_summary'])
    const items = Array.isArray(value['content']) ? value['content'] : []
    return said(items.flatMap(item => (isObject(item) && item['type'] === 'text' && typeof item['text'] === 'string' ? [item['text']] : [])).join('\n'))
  }
  const cut = value['output']
  if (value['truncated'] !== true || typeof cut !== 'string' || !/^\s*\{\s*"_multimodal"\s*:\s*true\b/.test(cut)) return undefined
  const first = /"text"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(cut)?.[1]
  if (first === undefined) return NO_RESULT
  try {
    const summary: unknown = JSON.parse(first)
    return typeof summary === 'string' ? said(summary) : NO_RESULT
  } catch {
    return NO_RESULT
  }
}

const IMAGE_DATA_URL = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi

const withoutImageData = (text: string) => text.replace(IMAGE_DATA_URL, '[image data]')

function decodedJson(text: string): Obj | readonly unknown[] | undefined {
  if (!/^\s*[[{]/.test(text)) return undefined
  try {
    const value: unknown = JSON.parse(text)
    return isObject(value) || Array.isArray(value) ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * The registry commands the gateway runs for a local chat when typed bare: every `read` and `control`
 * verdict of `command_verdict` in Hermes 0.23.3's gateway/session_commands.py. The catalog lists every
 * command and says nothing about this, and `command.dispatch` refuses the rest with `unsupported_command`.
 */
const GATEWAY_RUNS: ReadonlySet<string> = new Set([
  'title', 'approve', 'deny', 'goal', 'heartbeat', 'refine', 'review', 'loop', 'plan', 'moa', 'subgoal', 'status',
  'egress', 'context', 'whoami', 'profile', 'codex-runtime', 'personality', 'diff', 'verbose', 'footer', 'yolo',
  'approvals', 'reasoning', 'fast', 'voice', 'busy', 'autoprune', 'toolsets', 'skills', 'memory', 'bundles', 'learn',
  'init', 'cron', 'suggestions', 'blueprint', 'curator', 'kanban', 'commands', 'help', 'usage', 'login', 'topup',
  'insights', 'platforms', 'version', 'debug'
])

const HIGHWING_RUNS: ReadonlySet<string> = new Set(['new', ...Object.keys(OWN_COMMANDS)])

/** `desktop` is `null` for a command a desktop app should offer, else the reason it should not. */
const offered = (meta: unknown) => isObject(meta) && (meta.desktop === null || meta.desktop === undefined)

export function parseCatalog(reply: CommandsCatalogResult): SlashCatalog {
  if (!isObject(reply)) return []
  const pairs = Array.isArray(reply.pairs) ? reply.pairs : []
  const skills = isObject(reply.skills) ? reply.skills : {}
  const meta = isObject(reply.commands) ? reply.commands : {}
  const plugins = isObject(reply.plugin_commands) ? reply.plugin_commands : {}
  const commands: SlashEntry[] = []
  const skillRows: SlashEntry[] = []
  const seen = new Set<string>()
  for (const pair of pairs) {
    const [key, description] = Array.isArray(pair) ? pair : []
    if (!isString(key) || !isString(description) || !key.startsWith('/') || seen.has(key)) continue
    const name = key.slice(1)
    if (name === '' || /\s/.test(name)) continue
    seen.add(key)
    if (Object.hasOwn(skills, key)) {
      skillRows.push({ kind: 'skill', name, description })
    } else if (isObject(meta[key]) && (HIGHWING_RUNS.has(name) || ((GATEWAY_RUNS.has(name) || Object.hasOwn(plugins, name)) && offered(meta[key])))) {
      commands.push({ kind: 'command', name, description })
    }
  }
  return [...commands, ...skillRows]
}

export type Directive =
  | { readonly do: 'show'; readonly text: string }
  | { readonly do: 'submit'; readonly text: string; readonly apiText: string; readonly note: string | null }

/**
 * The canonical runner answers `exec` (a plugin or quick command too), `send` and `skill`
 * (gateway/session_commands.py:422-533). The client submits `message` with its own input id; the gateway
 * never does. `null` for a directive Highwing cannot carry out.
 */
export function parseDirective(reply: CommandDispatchResult | SessionControlDispatch, typed: string): Directive | null {
  if (!isObject(reply)) return null
  switch (reply.type) {
    case 'exec':
      return { do: 'show', text: stripAnsi(reply.output ?? '').trim() }
    case 'send':
    case 'skill': {
      if (!isString(reply.message) || reply.message.trim() === '') return null
      const display = isString(reply.display) && reply.display.trim() !== '' ? reply.display.trim() : typed
      const note = isString(reply.notice) && reply.notice.trim() !== '' ? stripAnsi(reply.notice).trim() : null
      return { do: 'submit', text: display, apiText: reply.message, note }
    }
    default:
      return null
  }
}

/** `seatable_profiles` absent, as on a Hermes older than it: `seatable` null, so every bot is offered. */
export function parseGroupSupport(reply: GroupsCapabilitiesResult): Extract<GroupSupport, { readonly is: 'able' }> {
  const seatable = isObject(reply) && isStrings(reply.seatable_profiles) ? reply.seatable_profiles as BotId[] : null
  return { is: 'able', driver: isObject(reply) && reply.driver === true, seatable }
}

function seatOf(raw: unknown): GroupMember {
  const seat = fields<RoomMember>(raw)
  const id = words(seat.raw('member_id'))
  const bot = words(seat.raw('profile'))
  const handle = words(seat.raw('handle'))
  if (id === null || bot === null || handle === null) throw new Unusable()
  return { id: id as MemberId, bot: bot as BotId, handle, name: words(seat.raw('display_name')) ?? handle }
}

const roomsMoved = (payload: unknown): readonly GroupId[] | 'all' =>
  usable(() => fields<GroupsChangedPayload>(payload).optList('room_ids'))?.filter(isGroupId) ?? 'all'

/**
 * A room as a list, a state or a create reply carries it. null: a room Highwing cannot use, left out of the list. A
 * seat with no `member_id`, `profile` or `handle`, as a room from before Hermes normalised rosters may hold, makes the
 * whole room unusable, because nothing could say who is in it.
 */
export function parseGroupFacts(room: Room): GroupFacts | null {
  return usable(() => {
    const read = fields<Room>(room)
    const id = read.str('room_id')
    const name = words(read.raw('name'))
    const seats = read.optList('members')
    if (!isGroupId(id) || name === null || seats === null) throw new Unusable()
    return { id, name, members: seats.map(seatOf), latestSeq: read.optInt('latest_seq'), epoch: read.optInt('authority_epoch') }
  })
}

/**
 * One `groups.list` page holds every live group: Hermes keeps at most 256 (`MAX_ACTIVE_ROOMS`) and pages 500 by
 * default (`MAX_ROOM_LIST_LIMIT`, gateway/hosted_rooms.py:46-47), so `next_offset` never names a second page.
 */
export function parseGroupList(reply: GroupsListResult): readonly GroupFacts[] {
  const rooms = isObject(reply) && Array.isArray(reply.rooms) ? reply.rooms as readonly Room[] : []
  return rooms.flatMap(room => parseGroupFacts(room) ?? [])
}

export const parseGroupMade = (reply: GroupsCreateResult): GroupFacts | null => (isObject(reply) ? parseGroupFacts(reply.room) : null)

const DOING: { readonly [status: string]: (tool: string | null) => Answering['doing'] } = {
  queued: () => 'waiting',
  running: tool => (tool === null ? 'thinking' : 'working'),
  stopping: () => 'stopping'
}

function answeringOf(raw: unknown): Answering | null {
  return usable(() => {
    const task = fields<RoomMemberActivity>(raw)
    const status = task.str('status')
    const tool = words(task.raw('tool'))
    if (!Object.hasOwn(DOING, status)) return null
    return { member: task.str('member_id') as MemberId, doing: DOING[status]!(tool), tool }
  })
}

/** `change_events` absent: Hermes does not push (gateway/hosted_room_context.py:52-63). */
export function parseGroupState(reply: GroupsStateResult): { readonly facts: GroupFacts; readonly answering: readonly Answering[]; readonly pushes: boolean } | null {
  if (!isObject(reply)) return null
  const facts = parseGroupFacts(reply.room)
  if (facts === null) return null
  const tasks = isObject(reply.driver_status) && Array.isArray(reply.driver_status.member_activity) ? reply.driver_status.member_activity : []
  return { facts, answering: tasks.flatMap(task => answeringOf(task) ?? []), pushes: reply.change_events === true }
}

const SILENT: { readonly [kind: string]: (payload: { readonly [key: string]: unknown }) => Pick<Extract<GroupEvent, { kind: 'silent' }>, 'why' | 'detail'> } = {
  'turn.failed': payload => ({ why: 'failed', detail: words(payload.error) }),
  'turn.cancelled': payload => ({ why: payload.reason === 'superseded_by_newer_user_event' ? 'superseded' : 'stopped', detail: null })
}

function groupEventOf(raw: unknown): GroupEvent | null {
  return usable(() => {
    const event = fields<RoomEvent>(raw)
    const kind = event.str('kind')
    const payload = event.optObj('payload') ?? {}
    const line = { seq: event.int('seq'), at: (event.optNum('created_at') ?? 0) * 1000 }
    if (kind === 'message.user') return { kind: 'said', ...line, id: event.str('event_id'), text: stripAnsi(fields<{ text: string }>(payload).str('text')) }
    if (kind !== 'message.member' && !Object.hasOwn(SILENT, kind)) return null
    const turn = fields<{ member_id: string; discussion_event_id: string; text: string }>(payload)
    const said = { ...line, member: turn.str('member_id') as MemberId, about: turn.str('discussion_event_id') }
    return kind === 'message.member' ? { kind: 'reply', ...said, text: stripAnsi(turn.str('text')) } : { kind: 'silent', ...said, ...SILENT[kind]!(payload) }
  })
}

export function parseGroupPage(reply: GroupsLogResult): { readonly events: readonly GroupEvent[]; readonly cursor: number; readonly more: boolean; readonly epoch: number | null } | null {
  return usable(() => {
    const page = fields<GroupsLogResult>(reply)
    const events = page.optList('events') ?? []
    const authority = page.optObj('authority')
    return {
      events: events.flatMap(event => groupEventOf(event) ?? []), cursor: page.int('cursor'), more: page.optBool('has_more') === true,
      epoch: authority === null ? null : fields<{ epoch: number }>(authority).optInt('epoch')
    }
  })
}

/**
 * A `cron.manage` list (tools/cronjob_tools.py). A run is failed unless Hermes wrote `ok` for it: it also
 * writes `error`, `delivery_failed` and `blocked_config` (cron/jobs.py:2456-2475). A row with no id is left out.
 * null: the reply lists nothing, as when the tool failed and says so in `error`.
 */
export function parseJobs(reply: CronManageResult): readonly Job[] | null {
  if (!isObject(reply) || !Array.isArray(reply.jobs)) return null
  return reply.jobs.flatMap((row): Job[] => {
    const job = usable(() => fields<CronJobRow>(row))
    const id = words(job?.raw('job_id'))
    if (job === null || id === null) return []
    const status = words(job.raw('last_status'))
    return [{
      id: id as JobId,
      name: words(job.raw('name')) ?? id,
      ranAt: words(job.raw('last_run_at')),
      failed: status !== null && status !== 'ok',
      error: words(job.raw('last_error'))
    }]
  })
}

/** Hermes desktop's tag for a job one bot owns in a store several bots share (apps/desktop/src/plugins/hermes-bots/cron.tsx:71-75). */
const BOT_TAG = /^\[bot:([a-z0-9][a-z0-9_-]*)\]\s*/i

const sameProfile = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

function routineOf(raw: unknown): { readonly routine: Routine; readonly owner: string } | null {
  return usable(() => {
    const row = fields<CronJobRow>(raw)
    const id = row.str('job_id')
    if (id === '') throw new Unusable()
    const named = row.optStr('name') ?? ''
    const state = row.optStr('state')
    return {
      routine: {
        id: id as RoutineId,
        name: named.replace(BOT_TAG, '').trim() || id,
        schedule: row.optStr('schedule') ?? '',
        paused: state === null ? row.optBool('enabled') === false : state === 'paused',
        nextRunAt: row.optStr('next_run_at')
      },
      owner: BOT_TAG.exec(named)?.[1] ?? 'default'
    }
  })
}

/**
 * A job as Hermes's cron REST routes answer it: the raw record of cron/jobs.json, which names its id `id` and its schedule's
 * words `schedule_display`, where a `cron.manage` row says `job_id` and `schedule`. The raw `schedule` is a dict of the parsed
 * schedule, so it is never read. null: the body is no job record.
 */
export function parseCronJob(body: unknown): Routine | null {
  return isObject(body) ? routineOf({ ...body, job_id: body.id, schedule: body.schedule_display })?.routine ?? null : null
}

/**
 * The jobs of a `cron.manage` list that belong to `bot`. A gateway that scoped the list to the bot's own store says so in
 * `scoped`, and every job is the bot's. An older one lists the launch profile's store, where a job is the bot's when its name
 * carries the bot's tag, and an untagged job is the default bot's (tools/cronjob_tools.py via tui_gateway/methods_tools.py:1311-1325).
 */
export function parseRoutines(reply: CronManageResult, bot: BotId): CommandOutcome<readonly Routine[]> {
  if (reply.success === false || words(reply.error) !== null) return { ok: false, refusal: { kind: 'rejected', message: `Hermes couldn't list the routines: ${words(reply.error) ?? 'it gave no reason.'}` } }
  const scoped = typeof reply.scoped === 'string' && sameProfile(reply.scoped, bot)
  const listed = (Array.isArray(reply.jobs) ? reply.jobs : []).flatMap(raw => routineOf(raw) ?? [])
  return { ok: true, value: listed.flatMap(({ routine, owner }) => (scoped || sameProfile(owner, bot) ? [routine] : [])) }
}

/** An add answers the job it made, or `success: false` and `error` for one the cron tool refused (tools/cronjob_tools.py). */
export function parseAdded(reply: CronManageResult): CommandOutcome {
  return reply.success === true && words(reply.error) === null
    ? { ok: true, value: undefined }
    : { ok: false, refusal: { kind: 'rejected', message: `Hermes couldn't add the job: ${words(reply.error) ?? 'it gave no reason.'}` } }
}

/** A pause or a resume answers the job as it is now, and a removal names the job it removed (tools/cronjob_tools.py:765-779). */
export function parseControlled(reply: CronManageResult, action: RoutineAction): CommandOutcome<Routine | null> {
  if (reply.success !== true) return { ok: false, refusal: { kind: 'rejected', message: `Hermes couldn't ${action} that routine: ${words(reply.error) ?? 'it gave no reason.'}` } }
  if (action === 'delete') return { ok: true, value: null }
  const changed = routineOf(reply.job)
  return changed === null ? { ok: false, refusal: { kind: 'rejected', message: "Hermes didn't say what became of that routine." } } : { ok: true, value: changed.routine }
}
