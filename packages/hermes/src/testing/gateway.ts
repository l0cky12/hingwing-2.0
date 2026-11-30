/**
 * The gateway a fixture is played from: Hermes's canonical dispatcher and the handlers the client
 * talks to, reduced to one story session and several chats per bot: its Bot Chat, the chats the
 * header seeds, and the chats an untitled create makes. Each rule cites the Hermes 0.23.3 source it
 * copies.
 */
import { createHash } from 'node:crypto'
import { PICTURE_MAX_BYTES, pictureTypeOf } from '../domain/bots'
import type { SessionEvent } from '../domain/reduce'
import { APPROVAL_MODES, type ApprovalMode } from '../domain/session'
import { GATEWAY_PROTOCOL, type Clock, type Reach } from '../wire/link'
import { parseEvent } from '../wire/parse'
import { BACKUP_KEYS, MASKED, type ChatSeed, type Fixture, type FixtureStep, type PluginSeed, type ProjectSeed, type Reads } from './fixture'
import { launchBookOf, type MemoryBook } from './memory-book'
import { checkParams } from './params'
import type { ProfileRegistry } from './profile-rest'
import { RuleBook } from './rules'
import { TaskModelBook } from './task-models'
import { ScriptedRooms } from './rooms'
import { ScriptedVault } from './vault'
import { ScriptedToolServers } from './tool-servers'

export interface Peer {
  write(frame: unknown): void
  close(code: number): void
}

export interface GatewayOptions {
  readonly clock: Clock
  readonly timing: 'instant' | 'recorded'
  readonly ringFrames: number
  readonly drop: { readonly afterPush: number; readonly missed: number } | null
  readonly onReceived?: (frame: unknown) => void
  /** Holds every reply this long after its call arrived, as a busy Hermes takes. Default 0. */
  readonly latencyMs?: number
}

/**
 * Writes each reply `ms` after the gateway wrote it, and every other frame at once unless a held
 * frame is still ahead of it, so the client reads frames in the order the gateway wrote them.
 */
function repliesHeld(peer: Peer, ms: number, clock: Clock): Peer {
  const queue: { readonly due: number; readonly send: () => void }[] = []
  let waiting = false
  const drain = () => {
    waiting = false
    while (queue[0] !== undefined && queue[0].due <= clock.now()) queue.shift()?.send()
    if (queue[0] === undefined) return
    waiting = true
    clock.setTimeout(drain, queue[0].due - clock.now())
  }
  const enqueue = (due: number, send: () => void) => {
    queue.push({ due: Math.max(due, queue.at(-1)?.due ?? due), send })
    if (!waiting) drain()
  }
  const isReply = (frame: unknown) => isObject(frame) && !('method' in frame) && 'id' in frame
  return {
    write: frame => enqueue(clock.now() + (isReply(frame) ? ms : 0), () => peer.write(frame)),
    close: code => enqueue(clock.now(), () => peer.close(code))
  }
}

/** The replay ring's bound per session (Hermes's tui_gateway/event_replay.py:30). */
export const RING_FRAMES = 512
export const ABNORMAL_CLOSE = 1006

type Obj = Readonly<Record<string, unknown>>
/** Skills Hermes never turns off, dropped from any off list it saves (agent/skill_utils.py:278). */
const ESSENTIAL_SKILLS: ReadonlySet<string> = new Set(['hermes-agent'])
type Params = Obj & { readonly seq: number }
type PushStep = Extract<FixtureStep, { push: unknown }>

const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''
/** Python's `type(value) is int`: a whole number, and not a boolean. */
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value)

type WireError = { readonly code: number; readonly message: string; readonly data?: unknown }

const epochOf = (step: FixtureStep): unknown => ('push' in step && isObject(step.push) && isObject(step.push.params) ? step.push.params.replay_epoch : undefined)

/** `tools/bot_desktop/runtime.py` `install_command`, as a Debian machine whose Hermes is not root says it. */
const SCREEN_INSTALL = 'sudo apt-get install -y --no-install-recommends tigervnc-standalone-server xfce4-panel xfwm4 xfdesktop4 xfce4-settings xfce4-terminal dbus-x11 x11-xserver-utils x11-utils x11-xkb-utils xauth fonts-dejavu-core'

/** How long Hermes waits for the answer to `display.install.sudo` (tui_gateway/methods_display.py:211). */
const SUDO_WAIT_MS = 300_000

/** A handler's refusal, as `AuthorityRefusal` reaches the wire (gateway/session_controls.py:401-406). */
class Refused extends Error {
  constructor(reason: string, readonly wire: WireError = { code: 4001, message: reason, data: { reason } }) {
    super(reason)
  }
}

class Later {
  constructor(readonly ms: number, readonly result: unknown) {}
}

const after = (ms: number | undefined, result: unknown) => (ms === undefined || ms === 0 ? result : new Later(ms, result))

/** A socket's `AuthorityConnection` (gateway/session_controls.py:157-190). */
interface Socket {
  readonly peer: Peer
  readonly reach: Reach
  readonly subscriptionId: string
  readonly subscriptions: Map<string, string>
  /** session id -> the seq this socket's last `session.events.since` answered. Spent by the next resume. */
  readonly replayCursors: Map<string, number>
}

interface Model { readonly model: string; readonly provider: string | null }

interface View {
  running: boolean
  generation: number
  revision: number
  title: string
  pending: readonly unknown[]
  readonly prompts: Map<string, Obj>
  /** The server requests still open, by id, as their frames carried them (gateway/session_server_requests.py:31-33). */
  readonly requests: Map<string, { readonly method: string; readonly params: unknown }>
  /** The open connector card as `connection.request` carried it, with the targets of its latest update (gateway/session_connections.py:30-34). */
  connection: Obj | null
  model: Model | null
  /** A model switch asked for during a turn. It commits when the turn ends (gateway/session_mutations.py:134-143). */
  deferred: Model | null
  switchesCommitted: number
  branchesCommitted: number
  turnsEnded: number
  /** null until the header or a recorded frame names it. */
  yolo: boolean | null
  info: Obj
  /** The newest to-do list, as the header or the latest `todo.updated` frame said it. Hermes keeps it to answer an attach (tui_gateway/tool_progress.py:133-137). */
  todos: Obj | null
}

const TRACK: { readonly [T in SessionEvent['type']]?: (view: View, event: Extract<SessionEvent, { type: T }>, payload: Obj) => void } = {
  'turn.started': view => { view.running = true },
  'turn.ended': view => {
    view.running = false
    view.turnsEnded++
    view.prompts.clear()
  },
  plan: (view, event, payload) => {
    if (!isInt(view.todos?.revision) || event.revision >= view.todos.revision) view.todos = payload
  },
  'prompt.opened': (view, event, payload) => void view.prompts.set(event.id, payload),
  'prompt.settled': (view, event) => void view.prompts.delete(event.id),
  'prompts.cancelled': (view, event) => event.ids.forEach(id => view.prompts.delete(id)),
  'request.cancelled': (view, event) => void view.requests.delete(event.id),
  connect: (view, event, payload) => {
    if (event.settled !== null) view.connection = null
    else if ('timeout_seconds' in payload) view.connection = payload
    else if (view.connection?.op_id === payload.op_id) view.connection = { ...view.connection, seq: payload.seq, targets: payload.targets }
  },
  meta: (view, event, payload) => {
    if (event.title !== undefined) view.title = event.title
    if (event.revision !== undefined) view.revision = event.revision
    if (event.generation !== undefined) view.generation = Math.max(view.generation, event.generation)
    if (event.tuning?.yolo !== undefined) view.yolo = event.tuning.yolo
    if (Array.isArray(payload.pending)) view.pending = payload.pending
    const said = Object.entries(payload).filter(([key]) => INFO_KEYS.has(key))
    if (said.length > 0) view.info = { ...view.info, ...Object.fromEntries(said) }
  }
}

/** The `info` fields of a session.info that an attach reply repeats (gateway/session_local.py:520-560). */
const INFO_KEYS: ReadonlySet<string> = new Set(['cwd', 'reasoning_effort', 'service_tier', 'fast'])

type Drop =
  | { readonly at: 'armed'; readonly afterPush: number; readonly missed: number }
  | { readonly at: 'holding'; readonly step: PushStep }
  | { readonly at: 'spent' }

type Handler = (gateway: ScriptedGateway, socket: Socket, params: Obj, routed: string) => unknown
type Check = (gateway: ScriptedGateway, socket: Socket, params: Obj, routed: string) => string | null

const known: Check = (gateway, _socket, params, routed) => (gateway.plays(params, routed) ? null : 'not_found')
const attached: Check = (gateway, socket, params, routed) =>
  gateway.plays(params, routed) && socket.subscriptions.has(gateway.sessionId) ? null : 'permission_denied'
const exactly = (...keys: readonly string[]): Check => (_gateway, _socket, params) =>
  Object.keys(params).length === keys.length && keys.every(key => key in params) ? null : 'invalid_params'
const strings = (allowed: readonly string[]) => (params: Obj) =>
  Object.entries(params).every(([key, value]) => allowed.includes(key) && typeof value === 'string')
/** `_parse` in gateway/session_commands.py:148-156: known keys, all strings, and one word for a name. */
const dispatchable: Check = (_gateway, _socket, params) =>
  strings(['session_id', 'profile', 'name', 'arg'])(params) && String(params.name ?? '').trim().replace(/^\//, '').split(/\s+/).filter(Boolean).length === 1
    ? null
    : 'invalid_params'
const runningGeneration: Check = (gateway, _socket, params) =>
  isInt(params.execution_generation) && gateway.view.running && gateway.view.generation === params.execution_generation ? null : 'stale_generation'
/** gateway/session_busy_controls.py:182-186: the closed key set, words that are not blank, and a whole-number generation. */
const correction: Check = (_gateway, _socket, params) =>
  Object.keys(params).every(key => ['session_id', 'profile', 'text', 'execution_generation'].includes(key)) && isText(params.text) && params.text.trim() !== '' && isInt(params.execution_generation)
    ? null
    : 'invalid_params'
const isString = (value: unknown): value is string => typeof value === 'string'
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'
const closed = (keys: Readonly<Record<string, (value: unknown) => boolean>>): Check => (_gateway, _socket, params) =>
  Object.entries(params).every(([key, value]) => Object.hasOwn(keys, key) && keys[key]!(value)) ? null : 'invalid_params'
const isWords = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const escapeHtml = (text: string) => text.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!)
const helperControl: Check = (gateway, socket, params, routed) =>
  closed({ session_id: isText, profile: isString, subagent_id: isText })(gateway, socket, params, routed) ?? (isText(params.subagent_id) ? null : 'invalid_params')
const exportParams = closed({ session_id: isString, profile: isString, format: isString, redact: isBoolean })
/** gateway/session_tui_side.py:33-38 */
const sideText: Check = (gateway, socket, params, routed) =>
  closed({ session_id: isString, profile: isString, text: isString })(gateway, socket, params, routed) ?? (String(params.text).trim() === '' ? 'invalid_params' : null)

/** The operations whose payload the story checks, each closed as Hermes parses it (persistence/authority/runtime.py:299-366). */
const PAYLOADS: Readonly<Record<string, (payload: Obj) => boolean>> = {
  reasoning: payload => Object.keys(payload).join() === 'effort' && (payload.effort === null || EFFORT_WORDS.has(String(payload.effort).trim().toLowerCase())),
  workspace: payload => Object.keys(payload).join() === 'cwd' && isText(payload.cwd) && payload.cwd.trim() !== '',
  compress: payload => Object.entries(payload).every(([key, value]) => key in COMPRESS_FIELDS && COMPRESS_FIELDS[key]!(value)),
  rewind: payload => isInt(payload.target_message_id) && payload.target_message_id > 0
    && Object.keys(payload).every(key => key === 'target_message_id' || (key === 'preserve_compaction_handoff' && isBoolean(payload[key]))),
  rename: payload => Object.keys(payload).join() === 'title' && isString(payload.title),
  archive: payload => Object.keys(payload).join() === 'archived' && isBoolean(payload.archived),
  delete: payload => Object.keys(payload).length === 0,
  sidebar: payload => Object.keys(payload).length > 0 && Object.entries(payload).every(([key, value]) => Object.hasOwn(SIDEBAR_FIELDS, key) && SIDEBAR_FIELDS[key]!(value))
}
const SIDEBAR_FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = { title: isString, archived: isBoolean, hidden: isBoolean, pinned: isBoolean, unread: isBoolean }
const EFFORT_WORDS: ReadonlySet<string> = new Set(['none', 'false', 'disabled', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
const COMPRESS_FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = { focus: isString, preview: isBoolean, partial: isBoolean, keep_last: isInt }
/** Operations that need `expected_generation` (gateway/session_mutations.py:20,154, persistence/authority/runtime.py:75). */
const FENCED: ReadonlySet<string> = new Set(['model', 'reasoning', 'workspace', 'editor_mcp', 'edit_policy', 'delete', 'rewind', 'reset', 'branch', 'compress'])
/** gateway/session_mutations.py:150-154: the closed field set, the generation an operation needs, then its payload. */
const mutation: Check = (_gateway, _socket, params) => mutationReason(params)
function mutationReason(params: Obj): string | null {
  const { operation, payload } = params
  const fields = Object.keys(params).filter(key => key !== 'expected_generation')
  if (fields.length !== 5 || !['session_id', 'request_id', 'expected_revision', 'operation', 'payload'].every(key => fields.includes(key))) return 'invalid_params'
  if (!isText(operation) || !isObject(payload) || (FENCED.has(operation) && !isInt(params.expected_generation))) return 'invalid_params'
  return PAYLOADS[operation]?.(payload) === false ? 'invalid_params' : null
}

/** A fence refusal carries both fresh fences. */
const fenced = (reason: string, held: Kept) =>
  new Refused(reason, { code: 4001, message: reason, data: { reason, revision: held.revision, execution_generation: held.generation } })

/** What `archive` and `delete` read and write of a chat: the story, or a chat beside it. */
interface Kept {
  readonly revision: number
  readonly generation: number
  readonly busy: boolean
  /** Sets the flag, moves the revision on and tells the chat's viewers. Answers the new revision. */
  flag(name: 'archived' | 'pinned', on: boolean): number
  remove(): void
}

const pendingRow = (gateway: ScriptedGateway, params: Obj) => gateway.view.pending.filter(isObject).find(row => row.admission_id === params.admission_id)
/** gateway/session_authority.py:817-821: a receipt is read only for a row of this session. The story knows the rows of its latest pending list. */
const listed: Check = (gateway, _socket, params) => (pendingRow(gateway, params) === undefined ? 'not_found' : null)
/** persistence/sqlite/authority/_admission_store.py:418-419: only an unknown row, and only by the generation it ran as. */
const lostGeneration: Check = (gateway, _socket, params) => {
  const row = pendingRow(gateway, params)
  return row?.status === 'unknown' && row.execution_generation === params.execution_generation ? null : 'stale_generation'
}

const submissionId: Check = (_gateway, _socket, params) => (isText(params.submission_id || params.input_id) ? null : 'invalid_params')
const stagedOnly: Check = (gateway, _socket, params, routed) => (gateway.staged(params.attachments, routed) ? null : 'invalid_params')

/** `_ATTACH_BYTES_MAX_BYTES` and `_ATTACHMENT_MAX_BYTES` (tui_gateway/prompt_attachments.py:20). */
export const IMAGE_MAX_BYTES = 25 * 1024 * 1024
export const FILE_MAX_BYTES = 256 * 1024 * 1024

const IMAGE_MAGIC: readonly { readonly ext: string; readonly mime: string; readonly at: number; readonly bytes: readonly number[] }[] = [
  { ext: '.png', mime: 'image/png', at: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { ext: '.jpg', mime: 'image/jpeg', at: 0, bytes: [0xff, 0xd8, 0xff] },
  { ext: '.gif', mime: 'image/gif', at: 0, bytes: [0x47, 0x49, 0x46, 0x38] },
  { ext: '.webp', mime: 'image/webp', at: 8, bytes: [0x57, 0x45, 0x42, 0x50] }
]

/** `_sniff_image_ext` (tui_gateway/prompt_attachments.py:91-99) reads the type from the name's extension first, then the `ext` hint, then the bytes. */
const EXT_MIME: Readonly<Record<string, string>> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
function suffixOf(name: string): string {
  const ext = /[^/\\]\.([^./\\]+)$/.exec(name)?.[1]
  return ext === undefined ? '' : `.${ext.toLowerCase()}`
}

/** Checks the characters only. The stricter `BASE64` repeats a group, which overflows the regex stack on a 25 MiB image. */
const BASE64_CHARS = /^[A-Za-z0-9+/]*={0,2}$/

/** Decoded bytes, or null for a payload Hermes refuses `invalid_params`: not base64, empty, or over `max`. */
function decoded(text: string, max: number): Buffer | null {
  const cleaned = text.replace(/\s/g, '')
  if (!BASE64_CHARS.test(cleaned) || cleaned.length === 0 || Math.floor(cleaned.length * 3 / 4) > max + 2) return null
  const bytes = Buffer.from(cleaned, 'base64')
  return bytes.byteLength === 0 || bytes.byteLength > max ? null : bytes
}

/** gateway/session_clarify_lock.py:20-22 */
const lockable: Check = (_gateway, _socket, params) => (isText(params.request_id) && isText(params.question_id) ? null : 'invalid_params')
/** gateway/session_connections.py:76-83: the card answers for its own session's operation. */
const ownCard: Check = (gateway, _socket, params) =>
  isObject(params.owner) && params.owner.type === 'session' && params.owner.session_id === gateway.sessionId && isText(params.op_id) && isObject(params.result) ? null : 'invalid_params'
/** gateway/session_connections.py:37-55, 102-108: the card's Try again names its own session, its targets, and `reconnect`. */
const ownRetry: Check = (gateway, _socket, params) =>
  isObject(params.owner) && params.owner.type === 'session' && params.owner.session_id === gateway.sessionId &&
  Array.isArray(params.connectors) && params.connectors.every(isText) && params.reconnect === true ? null : 'invalid_params'

/**
 * Bridges Hermes does not hand to a reconnecting viewer, because a second delivery would repeat the
 * action (gateway/local_desktop_ui.py:216-218). The two that wait on a card, `theme.pick` and `setup_beat`, are listed.
 */
const UNREPLAYED: ReadonlySet<string> = new Set(['terminal.read', 'preview.read', 'preview.act', 'window.read', 'theme.apply', 'tour'])

const AFTER: Readonly<Record<string, (view: View, params: Obj, reply: unknown) => void>> = {
  /** gateway/session_busy_controls.py:137-166: a YOLO set sends no session.info, so a later attach reply is the only other word of it. */
  'config.set': (view, params, reply) => {
    if (params.key === 'yolo' && isObject(reply) && (reply.value === '1' || reply.value === '0')) view.yolo = reply.value === '1'
  },
  /** gateway/session_server_requests.py:149-168: a lock is listed with the request until the last one settles it. */
  'clarify.lock': (view, params, reply) => {
    const id = String(params.request_id)
    const open = view.requests.get(id)
    if (open === undefined || !isObject(reply) || reply.status !== 'ok') return
    if (Array.isArray(reply.remaining) && reply.remaining.length === 0) return void view.requests.delete(id)
    const held = isObject(open.params) ? open.params : {}
    view.requests.set(id, { method: open.method, params: { ...held, answers: { ...(isObject(held.answers) ? held.answers : {}), [String(params.question_id)]: params.answer ?? null } } })
  }
}

/** `_ACTION_COMMANDS` and `_SUBGOAL_ACTIONS` in gateway/session_control_actions.py:15-22. */
const CONTROL_ACTIONS: ReadonlySet<string> = new Set([
  'goal.pause', 'goal.resume', 'goal.clear', 'goal.unwait', 'loop.pause', 'loop.resume', 'loop.stop', 'heartbeat.pause', 'heartbeat.resume', 'heartbeat.clear',
  'subgoal.add', 'subgoal.remove', 'subgoal.clear'
])
/** gateway/session_control_actions.py:26-35,136-143: the closed key sets of the call and of `args`, an action Hermes serves, and the argument it needs. */
const controlAction: Check = (gateway, socket, params, routed) => {
  const { action, args = {} } = params
  if (closed({ session_id: isString, profile: isString, action: isString, args: value => value === null || isObject(value) })(gateway, socket, params, routed) !== null) return 'invalid_params'
  const given = isObject(args) ? args : {}
  if (!isString(action) || !CONTROL_ACTIONS.has(action.trim()) || !Object.keys(given).every(key => key === 'text' || key === 'index')) return 'invalid_params'
  if (action === 'subgoal.remove' && !(isInt(given.index) && given.index >= 1)) return 'invalid_params'
  return action === 'subgoal.add' && !isWords(given.text) ? 'invalid_params' : null
}
/** `_ROLLBACK_FIELDS` and their types in gateway/session_tui_ops.py:203-230. A diff and a restore name a checkpoint. */
const rollback = (fields: Readonly<Record<string, (value: unknown) => boolean>>): Check => (gateway, socket, params, routed) =>
  closed({ session_id: isString, profile: isString, ...fields })(gateway, socket, params, routed) ?? ('hash' in fields && !isText(params.hash) ? 'invalid_params' : null)
/** `_parse` in gateway/session_reactions.py:13-24: a row by id or the newest of a role, an emoji that is not blank or none, and an author. */
const reaction: Check = (_gateway, _socket, params) => {
  const { row_id: row, newest_role: role, emoji, author = 'user' } = params
  const known = Object.keys(params).every(key => ['session_id', 'profile', 'row_id', 'newest_role', 'emoji', 'author'].includes(key))
  const addressed = row === undefined || row === null ? role === 'user' || role === 'assistant' : isInt(row)
  return known && addressed && (emoji === undefined || emoji === null || isWords(emoji)) && (author === 'user' || author === 'agent') ? null : 'invalid_params'
}

/**
 * The calls a story answers, each with the checks its handler makes first, in the handler's order.
 * A session verb on a socket that has not attached the session is `permission_denied` for a submit
 * and an answer, whether or not the session exists. An interrupt needs no attachment
 * (gateway/session_authority.py:972-976).
 */
const STORY_CHECKS: Readonly<Record<string, readonly Check[]>> = {
  /** gateway/session_controls.py:884-895 */
  'prompt.submit': [attached, submissionId, stagedOnly],
  /** gateway/session_controls.py:995-998, gateway/session_authority.py:1106-1117 */
  'approval.respond': [exactly('session_id', 'execution_generation', 'prompt_id', 'choice'), attached, runningGeneration],
  'clarify.respond': [exactly('session_id', 'execution_generation', 'prompt_id', 'answer'), attached, runningGeneration],
  'session.interrupt': [known, (gateway, _socket, params) => (gateway.view.generation === params.execution_generation ? null : 'stale_generation')],
  'clarify.lock': [lockable],
  'connection.respond': [ownCard],
  /** gateway/session_tui_side.py:33-45: the answer rides this socket's subscription, so the chat must be attached on it. */
  'prompt.btw': [sideText, known, attached],
  'prompt.background': [sideText, known, attached],
  /** gateway/session_tui_ops.py:89-101 */
  'session.export': [exportParams, known],
  /** gateway/session_tui_config.py:187-199: a set the story records, with no `scope`. */
  'config.set': [closed({ session_id: isString, profile: isString, key: isString, value: () => true }), known],
  'session.mutate': [mutation, known],
  'connectors.connect': [ownRetry],
  /** gateway/session_commands.py:422-425 */
  'command.dispatch': [known, dispatchable],
  /** gateway/session_busy_controls.py:181-200 */
  'session.steer': [correction, known, runningGeneration],
  'session.redirect': [correction, known, runningGeneration],
  /** gateway/session_authority.py:831-841 */
  'prompt.cancel': [known, listed],
  'prompt.steer_queued': [known, listed],
  /** gateway/session_queued_controls.py:213-220: the edit is a submission, read before the row it replaces. */
  'prompt.replace_queued': [attached, submissionId, listed],
  /** gateway/session_authority.py:907-914 */
  'prompt.resolve_unknown': [known, listed, lostGeneration],
  /** gateway/session_ancillary.py:294-305 */
  'process.kill': [closed({ session_id: isString, profile: isString, process_id: isText }), known],
  /** gateway/session_ancillary.py:38-47 */
  'subagent.interrupt': [helperControl, known],
  'session.control': [controlAction, known],
  'rollback.list': [rollback({ undo_since: value => typeof value === 'number', undo_message_id: isInt }), known],
  'rollback.diff': [rollback({ hash: isString }), known],
  'rollback.restore': [rollback({ hash: isString, file_path: isString, all: isBoolean }), known],
  'message.react': [reaction, known]
}
const ANY_STORY_CALL: readonly Check[] = [known]

/** Reads the Connect apps window makes. `connectors.connect` joins them only when the fixture has a board. */
const CONNECTOR_READS: ReadonlySet<string> = new Set(['connectors.catalog', 'connectors.accounts', 'connectors.accounts.remove', 'connectors.operation.status'])

interface HeldAccount {
  connection_id: string
  connector: string
  status: string
  label: string
  active: boolean
  created_at: string
  updated_at: string
}

interface ConnectorOp {
  readonly slug: string
  readonly url: string
  readonly connectionId: string | null
  polls: number
}

/** The strict session verbs that drop `profile` before their key check (gateway/session_controls.py:114-120). */
const PROFILE_IMPLICIT: ReadonlySet<string> = new Set([
  'session.create', 'session.list', 'session.info', 'session.resume', 'session.detach', 'prompt.submit', 'prompt.receipt', 'prompt.cancel',
  'prompt.resolve_unknown', 'prompt.steer_queued', 'prompt.replace_queued', 'session.interrupt', 'session.events.since', 'session.mutate',
  'session.stats', 'session.account_usage', 'approval.respond', 'clarify.respond'
])

/** The title Hermes gives the one chat a bot's row opens (tui_gateway/methods_profiles.py:150-181). */
const BOT_CHAT = 'Bot Chat'
/** What `profiles.list` says about a profile's sessions (gateway/session_group_controls.py:405-406). */
const SESSION_FIELDS: ReadonlySet<string> = new Set(['last_session', 'worker_session', 'canonical_session'])

interface Stream {
  readonly ring: readonly Params[]
  readonly epoch: string
}

/** The `approval.request` payload a seeded chat's turn waits on. No handler answers it. */
interface SeededApproval {
  readonly kind: 'approval'
  readonly prompt_id: string
  readonly execution_generation: number
  readonly command: string
  readonly description: string
  readonly choices: readonly string[]
}

class EchoChat implements Stream {
  readonly ring: Params[] = []
  readonly rows: Obj[] = []
  readonly epoch: string
  generation = 0
  revision = 0
  asking: SeededApproval | null = null
  /** A turn under way that `turnMs` holds open. */
  turning = false
  archived = false
  pinned = false
  yolo = false
  parent: string | null = null
  startedAt = 0
  /** How many of the newest rows a resume shows. null: all of them. */
  shown: number | null = null
  /** The folder it works in. null: none was named, so it is in Home. */
  cwd: string | null = null

  /** `hidden`: out of `session.list` unless it asks for hidden chats, as a Bot Chat is (hermes-bots/canonical-chat.ts:319). */
  constructor(readonly id: string, readonly profile: string, public title: string, public hidden = false) {
    this.epoch = `${id}-epoch`
  }

  get model(): Model {
    return { model: `${this.profile}-model`, provider: null }
  }

  get nextRowId(): number {
    return Math.max(0, ...this.rows.map(row => (isInt(row.row_id) ? row.row_id : 0))) + 1
  }

  /** Only a seeded approval or a `turnMs` turn keeps a turn open: any other echo turn ends before the next frame is read. */
  get running(): boolean {
    return this.asking !== null || this.turning
  }

  /** A row of `session.active_list` (gateway/session_active_list.py:36-46). Only a running chat is live here, as `listed` says. */
  activeRow(): Obj {
    return {
      current: false, id: this.id, session_key: this.id, last_active: this.startedAt, started_at: this.startedAt, message_count: this.rows.length,
      model: this.model.model, preview: '', title: this.title, source: 'gui', status: this.asking === null ? 'working' : 'waiting'
    }
  }

  /** A row of `session.list` (gateway/session_listing.py:67-70). `picker` adds what a picker shows (gateway/session_picker_fields.py:24-43). */
  listRow(picker: boolean): Obj {
    const said = (row: Obj | undefined) => (typeof row?.timestamp === 'number' ? row.timestamp : null)
    return {
      session_id: this.id, id: this.id, resolved_id: this.id, title: this.title, source: 'gui', started_at: said(this.rows[0]),
      message_count: this.rows.length, model: this.model.model, running: this.running,
      ...(picker ? { preview: this.rows.at(-1)?.text ?? null, last_active_at: said(this.rows.at(-1)), pinned: this.pinned } : {})
    }
  }

  exported(format: string): string {
    if (format === 'json') return JSON.stringify({ id: this.id, title: this.title, messages: this.rows }, null, 2)
    const markdown = [`# ${this.title}`, ...this.rows.map(row => `## ${String(row.role)}\n\n${String(row.text ?? '')}`)].join('\n\n')
    return format === 'md' ? markdown : `<!doctype html><title>${escapeHtml(this.title)}</title><pre>${escapeHtml(markdown)}</pre>`
  }

  /** A row of `projects.tree` (tui_gateway/methods_projects.py:335-350, stamped by tui_gateway/project_tree.py `stamp_profile`). A branch names its parent twice. */
  treeRow(parent: string | null): Obj {
    const lastActive = this.rows.at(-1)?.timestamp
    return {
      id: this.id, _lineage_root_id: this.id, _lineage_ids: null, parent_session_id: parent, _reset_from: null, _branched_from: parent,
      title: this.title, preview: this.rows.at(-1)?.text ?? null, started_at: this.startedAt, ended_at: null,
      last_active: typeof lastActive === 'number' ? lastActive : this.startedAt, source: 'gui', archived: false, message_count: this.rows.length,
      tool_call_count: 0, is_active: false, profile: this.profile, cwd: this.cwd
    }
  }
}

function seeded(profile: string, seed: ChatSeed): EchoChat {
  const chat = new EchoChat(seed.id, profile, seed.title, seed.hidden === true)
  seed.rows.forEach((row, at) => chat.rows.push('name' in row
    ? { role: row.role, name: row.name, context: row.name, ...(row.args === undefined ? {} : { args: row.args }), ...(row.content === undefined ? {} : { content: row.content }), ...(row.timestamp === undefined ? {} : { timestamp: row.timestamp }) }
    : { role: row.role, text: row.text, timestamp: 'timestamp' in row && row.timestamp !== undefined ? row.timestamp : seed.last_active, row_id: at + 1 }))
  chat.parent = seed.branched_from ?? null
  chat.shown = seed.shown ?? null
  chat.cwd = seed.cwd ?? null
  chat.startedAt = seed.last_active
  chat.pinned = seed.pinned === true
  if (seed.asking === undefined) return chat
  chat.generation = 1
  chat.asking = {
    kind: 'approval', prompt_id: `${seed.id}-approval`, execution_generation: 1, command: seed.asking.command,
    description: seed.asking.description, choices: ['once', 'deny', 'session', 'always']
  }
  return chat
}

/**
 * `session.events.since` (gateway/session_controls.py:805-822, gateway/session_events.py:126-138).
 * `cursor` is the seq a resume on the same socket continues from, or null when the client needs a snapshot.
 */
function replayOf({ ring, epoch }: Stream, ringFrames: number, params: Obj, openRequests: readonly unknown[]): { readonly reply: Obj; readonly cursor: number | null } {
  const { last_sequence: sequence = params.last_seen ?? 0, replay_epoch: asked } = params
  if (!isInt(sequence) || sequence < 0 || (asked !== undefined && asked !== null && typeof asked !== 'string')) throw new Refused('invalid_params')
  const latest = ring.at(-1)?.seq ?? 0
  const missing = asked !== epoch || sequence > latest || sequence < latest - ringFrames
  const events = missing ? [] : ring.filter(frame => frame.seq > sequence)
  return {
    reply: {
      events, latest_seq: latest, last_sequence: latest, epoch, replay_epoch: epoch,
      truncated: missing, snapshot_required: missing, count: events.length, open_requests: openRequests
    },
    cursor: missing ? null : events.at(-1)?.seq ?? sequence
  }
}

/** A resume that leaves older rows out marks its first row `archived_truncated` (gateway/session_local_recovery.py:370-388). */
const trimmed = (rows: readonly Obj[]): readonly Obj[] => rows.map((row, at) => (at === 0 ? { ...row, archived_truncated: true } : row))

interface Held extends Stream {
  readonly id: string
  readonly rows: readonly unknown[]
  readonly running: boolean
  readonly generation: number
  readonly revision: number
  readonly title: string
  readonly model: Model | null
  readonly yolo: boolean | null
  readonly cwd?: string
  readonly info: Obj
  readonly pending: readonly unknown[]
  readonly prompts: readonly unknown[]
  readonly openRequests: readonly unknown[]
  readonly connection: Obj | null
  readonly todos: Obj | null
}

/**
 * The snapshot `session.resume` answers (gateway/session_controls.py:659-769), read at the stream's watermark. `messages` is
 * the stored history, handoffs included (:140-148). `display_messages` leaves each handoff out (:753-756, :122-129).
 */
function snapshotOf(held: Held, subscriptionId: string, params: Obj): Obj {
  const omit = params.omit_messages === true
  const { model } = held
  return {
    session_id: held.id, stored_session_id: held.id,
    messages: omit ? [] : held.rows, ...(omit ? { messages_omitted: true } : {}), message_count: held.rows.length, todo_state: held.todos,
    ...(params.display_projection === true ? { display_messages: held.rows.filter(row => !isObject(row) || row.row_kind !== 'compaction') } : {}),
    running: held.running, authority_epoch: 1, replay_epoch: held.epoch, last_sequence: held.ring.at(-1)?.seq ?? 0,
    subscription_id: subscriptionId, revision: held.revision, execution_generation: held.generation,
    pending: held.pending, prompts: held.prompts,
    info: {
      ...held.info, desktop_protocol: GATEWAY_PROTOCOL, title: held.title,
      ...(model === null ? {} : { model: model.model, ...(model.provider === null ? {} : { provider: model.provider }) }),
      ...(held.yolo === null ? {} : { yolo: held.yolo }),
      ...(held.cwd === undefined ? {} : { cwd: held.cwd })
    },
    pending_connection: held.connection, open_requests: held.openRequests
  }
}

/**
 * `complete_path` (gateway/session_complete_path.py:15-40): known keys, all strings, then `{ items: [] }` for an empty
 * word or no session. Only a call that gets past those is authorized, with `authorize`.
 */
function pathItems(gateway: ScriptedGateway, params: Obj, authorize: () => void): unknown {
  if (!strings(['session_id', 'profile', 'word', 'cwd'])(params)) throw new Refused('invalid_params')
  const { word, session_id } = params
  if (!isText(word) || !isText(session_id)) return { items: [] }
  authorize()
  return gateway.fixture.header.paths?.words[word] ?? { items: [] }
}

/** `_YOLO_WORDS` in gateway/session_busy_controls.py:134 */
const SWITCH_WORDS: Readonly<Record<string, string>> = { 1: '1', on: '1', true: '1', 0: '0', off: '0', false: '0' }
/** gateway/session_busy_controls.py:45-46 */
const BUSY_MODES: readonly unknown[] = ['interrupt', 'steer', 'queue']

const refusal = (reason: string, data: Obj = {}): { error: WireError } => ({ error: { code: 4001, message: reason, data: { reason, ...data } } })

type PluginState = Omit<PluginSeed, 'key' | 'status'> & { readonly key: string; status: PluginSeed['status']; readonly catalog_name?: string }

const pluginRow = ({ name, key, version, description, source, status, catalog_name }: PluginState) =>
  ({ name, key, version, description, source, status, portable: false, install_dir: '', has_desktop_half: false, servers: [], tools: [], ...(catalog_name === undefined ? {} : { catalog_name }) })

/** gateway/session_controls.py:386-392 */
const unknownMethod = (method: string) => new Refused('unknown_method', { code: -32601, message: `unknown method: ${method}`, data: { reason: 'unknown_method' } })

/** hermes_constants.py:414 */
const PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/
/** hermes_cli/profiles.py:279 */
const RESERVED_NAMES: ReadonlySet<string> = new Set(['hermes', 'default', 'test', 'tmp', 'root', 'sudo'])
/** hermes_cli/profiles.py:348-365 */
const NAME_RULE = "Use lowercase letters, numbers, '-' or '_', starting with a letter or number, up to 64 characters"

/** `repr` of a Python str, which picks the quote that needs no escape. */
function pyRepr(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'"
  return `${quote}${text.replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`)}${quote}`
}

/** `_suggest_profile_name` (hermes_cli/profiles.py:354-357). */
function suggestedName(name: string): string {
  const candidate = name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 64)
  return PROFILE_ID.test(candidate) ? candidate : 'my-work'
}

/**
 * A refused create (tui_gateway/methods_profiles.py:332-339): `error.message` is the whole reason, and `data`
 * repeats it in parts of at most 200 characters (hermes_cli/profile_provision.py:190-202).
 */
const refusedCreate = (code: number, message: string, type: string, text: string = message) =>
  new Refused(message, { code, message, data: { type, message_parts: text.match(/[\s\S]{1,200}/g) ?? [] } })

/** The reason `create_profile` refuses a name (hermes_cli/profiles.py:1372-1373 and :398-415), or null. */
function nameRefusal(canon: string, taken: (name: string) => boolean): Refused | null {
  if (canon === 'default') return refusedCreate(4062, "Cannot create a profile named 'default' — it is the built-in profile (~/.hermes).", 'ValueError')
  if (!PROFILE_ID.test(canon)) {
    const suggestion = suggestedName(canon)
    return refusedCreate(4062, `${pyRepr(canon)} is not a valid profile name. ${NAME_RULE} (for example: ${suggestion}). Then run \`hermes profile create ${suggestion}\`.`, 'ValueError')
  }
  if (RESERVED_NAMES.has(canon)) {
    return refusedCreate(4062, `Profile name ${pyRepr(canon)} is reserved — it collides with either the Hermes installation itself or a common system binary.  Pick a different name.`, 'ValueError')
  }
  if (taken(canon)) {
    return refusedCreate(4062, `A profile named '${canon}' already exists. Switch to it with \`hermes profile use ${canon}\`, see all profiles with \`hermes profile list\`, or choose a different name.`, 'FileExistsError')
  }
  return null
}

interface Parent {
  readonly id: string
  readonly profile: string
  readonly title: string
  readonly rows: readonly Obj[]
  readonly generation: number
  readonly busy: boolean
  readonly revision: number
  commit(result: Obj): number
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (!isObject(value)) return JSON.stringify(value) ?? 'null'
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
}

function rowsThrough(rows: readonly Obj[], through: number): readonly Obj[] | null {
  const at = rows.findIndex(row => row.row_id === through)
  if (at < 0) return null
  let end = at + 1
  if (rows[at]?.role === 'assistant') while (rows[end]?.role === 'tool') end++
  return rows.slice(0, end)
}

/**
 * The rows Hermes can still cut a branch through (persistence/sqlite/authority/_mutation_publish.py `_branch_boundary`). Rows a
 * compaction archived stay in the history the chat shows, before its handoff, but are not active. The handoff's own row, the
 * summary, is (persistence/sqlite/authority/_mutation.py:171-182).
 */
function activeRows(rows: readonly Obj[]): readonly Obj[] {
  const handoff = rows.findLastIndex(row => row.row_kind === 'compaction')
  return handoff < 0 ? rows : rows.slice(handoff)
}

/** An editor call's refusal, which carries no `data` (tui_gateway/server.py:751-753). */
const refusedProfile = (code: number, message: string) => new Refused(message, { code, message })

/** agent/pet/generate/imagegen.py:126-130 */
const NO_PET_BACKEND = 'Pet generation needs an image backend that supports reference images. Open `hermes tools` → Image Generation and configure Nous Portal, OpenRouter, or OpenAI (gpt-image-2) with an API key.'

/** `_is_petdex_host` (agent/pet/store.py:215-221) */
function petdexHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'petdex.dev' || host.endsWith('.petdex.dev')
  } catch {
    return false
  }
}

/** utils/env.py:8 */
const TRUTHY: ReadonlySet<string> = new Set(['1', 'true', 'yes', 'on'])
/** `is_truthy_value` (utils/env.py:11-17) */
const truthy = (value: unknown) => (typeof value === 'string' ? TRUTHY.has(value.trim().toLowerCase()) : Boolean(value))
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

function offered(models: Obj): Model[] {
  const rows = Array.isArray(models.providers) ? models.providers.filter(isObject) : []
  return rows.flatMap(row => (Array.isArray(row.models) ? row.models.filter(isText) : []).map(model => ({ model, provider: isText(row.slug) ? row.slug : null })))
}

/** `tui_usage` (gateway/session_usage.py:130-147): the status-bar view of a `session.stats` dict, less what Highwing never reads. */
function usageView(stats: Obj): Obj {
  const count = (key: string) => (isInt(stats[key]) ? stats[key] : 0)
  const max = count('context_length')
  const used = Math.min(count('last_prompt_tokens'), max)
  const source = isText(stats.context_source) ? stats.context_source : 'provider_usage'
  return {
    model: isText(stats.model) ? stats.model : '', input: count('input_tokens') || count('prompt_tokens'),
    output: count('output_tokens') || count('completion_tokens'), reasoning: count('reasoning_tokens'),
    prompt: count('prompt_tokens'), completion: count('completion_tokens'), total: count('total_tokens'), calls: count('api_calls'),
    ...(used === 0 ? {} : {
      context_used: used, context_max: max, context_percent: Math.max(0, Math.min(100, Math.round(used / max * 100))),
      context_source: source, context_estimated: source !== 'provider_usage'
    })
  }
}

const YOLO_WORDS: Readonly<Record<string, boolean>> = { 1: true, on: true, true: true, 0: false, off: false, false: false }

const tokenFor = ({ model }: Model) => `confirm-${model}`

function sameAnswer(recorded: unknown, sent: unknown): boolean {
  if (recorded === MASKED) return typeof sent === 'string' && sent !== ''
  if (Array.isArray(recorded)) return Array.isArray(sent) && sent.length === recorded.length && recorded.every((item, index) => sameAnswer(item, sent[index]))
  if (!isObject(recorded)) return recorded === sent
  return isObject(sent) && Object.keys(sent).length === Object.keys(recorded).length && Object.entries(recorded).every(([key, value]) => key in sent && sameAnswer(value, sent[key]))
}

const modelOf = (value: Obj | undefined): Model | null =>
  value !== undefined && isText(value.model) ? { model: value.model, provider: isText(value.provider) ? value.provider : null } : null

/** gateway/session_controls.py:779-803. The subscription is looked up on the routed profile's connection. */
const detach: Handler = (gateway, socket, params, routed) => {
  const { session_id, subscription_id } = params
  if (!isText(session_id) || !isText(subscription_id)) throw new Refused('invalid_params')
  const detached = gateway.profileOf(session_id) === routed && socket.subscriptions.get(session_id) === subscription_id
  if (detached) socket.subscriptions.delete(session_id)
  return { session_id, subscription_id, detached }
}

const MUTATIONS: Readonly<Record<string, (gateway: ScriptedGateway, params: Obj, routed: string) => unknown>> = {
  model: (gateway, params, routed) => gateway.switchModel(params, routed),
  archive: (gateway, params, routed) => {
    gateway.authorize(params, routed)
    return gateway.archive(params, gateway.storyKept())
  },
  sidebar: (gateway, params, routed) => {
    gateway.authorize(params, routed)
    return gateway.sidebar(params, gateway.storyKept())
  },
  delete: (gateway, params, routed) => {
    gateway.authorize(params, routed)
    return gateway.remove(params, gateway.storyKept())
  },
  branch: (gateway, params, routed) => {
    gateway.authorize(params, routed)
    return gateway.branch(gateway.storyParent(), params, routed)
  }
}

const HANDLERS: Readonly<Record<string, Handler>> = {
  /** tui_gateway/methods_voice.py:526-545 */
  'client.capabilities': () => ({ server_requests: ['clarify', 'secret', 'sudo'], declines_not_shown: true, canonical_clarify_batch: true }),
  /** gateway/session_controls.py:571-590 */
  'runtime.describe': (gateway, _socket, params) => {
    if (Object.keys(params).length > 0) throw new Refused('invalid_params')
    return gateway.fixture.header.describe
  },
  /** gateway/session_controls.py:599-656 */
  'session.list': (gateway, _socket, params, routed) => {
    const { limit = 200, scope = 'live' } = params
    if (!isInt(limit) || limit < 1 || limit > 200 || (scope !== 'live' && scope !== 'stored') || ('title' in params && 'scope' in params)) {
      throw new Refused('invalid_params')
    }
    if ('title' in params) return { sessions: params.title === BOT_CHAT ? gateway.titledRows(routed) : [], scope: 'stored' }
    if (routed !== gateway.home) return gateway.listed(routed, scope, params.include_hidden === true, params.picker === true)
    if (scope === 'stored') return { sessions: gateway.branchRows(routed, params.picker === true), scope, next_cursor: null }
    const { list } = gateway.fixture.header
    const rows = isObject(list) && Array.isArray(list.sessions) ? list.sessions.filter(isObject) : []
    const shown = rows.filter(row => row.session_id !== gateway.sessionId || gateway.storyListed(params.include_hidden === true))
    const story = { running: gateway.view.running, ...(params.picker === true ? { pinned: gateway.storyPinned() } : {}) }
    return { sessions: shown.map(row => (row.session_id === gateway.sessionId ? { ...row, ...story } : row)), scope }
  },
  /** gateway/session_active_list.py:27-47 */
  'session.active_list': (gateway, _socket, _params, routed) => ({ sessions: gateway.activeRows(routed) }),
  /** gateway/session_discovery.py:8-35 */
  'commands.catalog': (gateway, _socket, params, routed) => {
    const { catalog } = gateway.fixture.header
    if (catalog === undefined && gateway.fixture.header.skills === undefined) throw new Refused('unknown_method', { code: -32601, message: 'unknown method: commands.catalog', data: { reason: 'unknown_method' } })
    if (!strings(['session_id', 'profile'])(params)) throw new Refused('invalid_params')
    if (params.session_id !== undefined && params.session_id !== '') gateway.authorize(params, routed)
    return gateway.withSkills(isObject(catalog) ? catalog : {}, isText(params.profile) ? params.profile : null)
  },
  /**
   * gateway/session_controls.py:505-569: a create ends in a resume of the session, and a titled one
   * is get-or-create. `hidden` is popped before the field check, so it needs no place in `runtime.describe`.
   */
  'session.create': (gateway, socket, params, routed) => {
    if ('hidden' in params && typeof params.hidden !== 'boolean') throw new Refused('invalid_params')
    if (params.title === undefined) return gateway.open(socket, gateway.newChat(routed, params.request_id, params.cwd), {})
    if (params.title !== BOT_CHAT) throw new Refused('unsupported_command')
    return gateway.botChat(socket, routed) ?? gateway.open(socket, gateway.newBotChat(routed), {})
  },
  'session.resume': (gateway, socket, params, routed) => {
    gateway.authorize(params, routed)
    return gateway.attach(socket, params)
  },
  'session.events.since': (gateway, socket, params, routed) => {
    gateway.authorize(params, routed)
    const { reply, cursor } = replayOf(gateway, gateway.options.ringFrames, params, gateway.openRequestList())
    if (cursor !== null) socket.replayCursors.set(gateway.sessionId, cursor)
    gateway.releaseHeld()
    return reply
  },
  /** gateway/session_config.py:11-13 */
  'model.options': (gateway, _socket, params, routed) => {
    if (params.session_id === undefined || params.session_id === null) return gateway.modelMenu(gateway.pinnedModel(routed) ?? gateway.view.model)
    gateway.authorize(params, routed)
    return gateway.modelMenu(gateway.view.model)
  },
  /** gateway/session_usage.py:265-274 */
  'session.stats': (gateway, _socket, params, routed) => {
    const { usage } = gateway.fixture.header
    if (usage === undefined) throw unknownMethod('session.stats')
    gateway.authorize(params, routed)
    return gateway.view.turnsEnded === 0 ? usage.before : usage.after
  },
  /** gateway/session_tui_reads.py:135-149 */
  'session.context_breakdown': (gateway, _socket, params, routed) => {
    const { usage } = gateway.fixture.header
    if (usage === undefined) throw unknownMethod('session.context_breakdown')
    gateway.authorize(params, routed)
    return usage.breakdown
  },
  'session.account_usage': (gateway, _socket, params, routed) => {
    const canned = gateway.fixture.header.accountUsage
    if (canned === undefined) throw unknownMethod('session.account_usage')
    gateway.authorize(params, routed)
    return canned
  },
  'usage.bars': gateway => {
    const canned = gateway.fixture.header.usageBars
    if (canned === undefined) throw unknownMethod('usage.bars')
    return canned
  },
  'insights.get': gateway => {
    const canned = gateway.fixture.header.insights
    if (canned === undefined) throw unknownMethod('insights.get')
    return canned
  },
  'complete.path': (gateway, _socket, params, routed) => pathItems(gateway, params, () => gateway.authorize(params, routed)),
  /** tui_gateway/methods_profiles.py:271-290 */
  'profiles.list': (gateway, socket) => gateway.roster(socket),
  /** tui_gateway/methods_profiles.py:296-347 */
  'profiles.create': (gateway, socket, params) => gateway.create(socket, params),
  'projects.tree': (gateway, socket, params, routed) => gateway.tree(socket, params, routed),
  'projects.project_sessions': (gateway, socket, params, routed) => gateway.projectSessions(socket, params, routed),
  'projects.create': (gateway, socket, params, routed) => gateway.createProject(socket, params, routed),
  'projects.update': (gateway, socket, params, routed) => gateway.updateProject(socket, params, routed),
  'projects.delete': (gateway, socket, params, routed) => gateway.deleteProject(socket, params, routed),
  /** tui_gateway/methods_profiles.py:350-384 */
  'profiles.describe': (gateway, socket, params) => gateway.describeProfile(socket, params),
  /** tui_gateway/methods_profiles.py:387-410 */
  'profiles.configure': (gateway, socket, params) => gateway.configure(socket, params),
  /** tui_gateway/methods_profiles.py:413-448 */
  'profiles.set_asset': (gateway, socket, params) => gateway.setAsset(socket, params),
  /** tui_gateway/methods_profiles.py:451-465 */
  'profiles.get_asset': (gateway, socket, params) => gateway.getAsset(socket, params),
  /** tui_gateway/methods_images.py:57-96 */
  'image.generate': (gateway, socket, params) => gateway.generate(socket, params),
  /** tui_gateway/methods_voice.py `_voice_toggle_status`, the one action Highwing asks for. */
  'voice.toggle': (gateway, socket) => gateway.voiceStatus(socket),
  'display.status': (gateway, _socket, _params, routed) => gateway.screenStatus(routed),
  'display.thumbnail': (gateway, _socket, _params, routed) => gateway.screenFrame(routed),
  'display.observe': (gateway, socket, params, routed) => gateway.observe(socket, params, routed),
  'display.lease.acquire': (gateway, socket, params, routed) => gateway.lease(socket, params, routed, 'human'),
  'display.lease.release': (gateway, socket, params, routed) => gateway.lease(socket, params, routed, 'agent'),
  'display.start': (gateway, _socket, _params, routed) => gateway.screenStart(routed),
  'display.install': (gateway, socket, _params, routed) => gateway.screenInstall(socket, routed),
  'llm.oneshot': (gateway, socket) => gateway.oneshot(socket),
  /** tui_gateway/methods_vault.py */
  'vault.sources': (gateway, socket, params, routed) => gateway.vaultCall(socket, 'vault.sources', params, routed),
  'vault.list': (gateway, socket, params, routed) => gateway.vaultCall(socket, 'vault.list', params, routed),
  'vault.source.set': (gateway, socket, params, routed) => gateway.vaultCall(socket, 'vault.source.set', params, routed),
  'vault.unlock': (gateway, socket, params, routed) => gateway.vaultCall(socket, 'vault.unlock', params, routed),
  'vault.lock': (gateway, socket, params, routed) => gateway.vaultCall(socket, 'vault.lock', params, routed),
  /** tui_gateway/methods_tools.py:447-466 */
  'cli.exec': (gateway, socket, params) => gateway.cliExec(socket, params),
  /** tui_gateway/methods_session.py:1467-1495 */
  'pet.gallery': (gateway, socket) => gateway.petGallery(socket),
  /** tui_gateway/methods_session.py:1557-1563 */
  'pet.thumb': (gateway, socket, params) => gateway.petThumb(socket, params),
  'pet.generate': (gateway, socket, params) => gateway.petGenerate(socket, params),
  /** tui_gateway/methods_tools.py binds these to agent/learning_mutations.py. A profile key is not one of their params. */
  'learning.frames': (gateway, socket) => gateway.learning('learning.frames', socket).frames(),
  // A `memory:` id names a memory entry. Any other names a skill of the profile the gateway runs as (agent/learning_mutations.py:139-159).
  'learning.detail': (gateway, socket, params) => (gateway.readsSkill(params)
    ? gateway.skillDetail(params)
    : gateway.learning('learning.detail', socket).detail(typeof params.id === 'string' ? params.id : '')),
  'learning.edit': (gateway, socket, params) => gateway.learning('learning.edit', socket).edit(typeof params.id === 'string' ? params.id : '', typeof params.content === 'string' ? params.content : ''),
  'learning.delete': (gateway, socket, params) => gateway.learning('learning.delete', socket).remove(typeof params.id === 'string' ? params.id : ''),
  /** tui_gateway/methods_tools.py:1470-1612 */
  ...Object.fromEntries(['list', 'status', 'add', 'test', 'remove'].map(verb => [`mcp.servers.${verb}`, ((gateway, socket, params, routed) => gateway.toolServers(socket, `mcp.servers.${verb}`, params, routed)) satisfies Handler])),
  /** tui_gateway/methods_tools.py:1939-1947 */
  'plugins.manage': (gateway, socket, params, routed) => gateway.plugins(socket, params, routed),
  /** tui_gateway/methods_tools.py:234-273 */
  'tools.list': (gateway, socket, params) => gateway.toolsets(socket, params),
  /** tui_gateway/methods_tools.py:1311-1325 */
  'cron.manage': (gateway, socket, params, routed) => gateway.cron(socket, params, routed),
  'session.mutate': (gateway, socket, params, routed) => {
    const mutation = typeof params.operation === 'string' && Object.hasOwn(MUTATIONS, params.operation) ? MUTATIONS[params.operation] : undefined
    return mutation === undefined ? gateway.story(socket, 'session.mutate', params, routed) : mutation(gateway, params, routed)
  },
  /** gateway/session_config.py:65-73 hands the session controls to gateway/session_busy_controls.py:30-56. */
  'config.get': (gateway, _socket, params, routed) => (params.key === 'approval_mode' ? gateway.readApprovals(params, routed, null)
    : params.key === 'mtime' && gateway.rules !== null ? gateway.configStamp(params, routed)
    : gateway.control(params, routed, false)),
  /** gateway/session_tui_config.py:187-193 */
  'config.set': (gateway, socket, params, routed) => {
    if (gateway.awaits('config.set')) return gateway.story(socket, 'config.set', params, routed)
    if (params.key === 'approval_mode') return gateway.setApprovals(params, routed, null)
    return params.key === 'yolo' || gateway.fixture.header.controls === undefined ? gateway.setYolo(params, routed, null) : gateway.control(params, routed, true)
  },
  'session.transcript': (gateway, socket, params, routed) => {
    if (gateway.awaits('session.transcript')) return gateway.story(socket, 'session.transcript', params, routed)
    gateway.authorize(params, routed)
    return gateway.transcript(params)
  },
  'session.detach': detach,
  /** gateway/session_ancillary.py:226-237: the session's own projection, which the story names. */
  'process.list': (gateway, _socket, params, routed) => gateway.read('process.list', params, routed),
  'session.control.read': (gateway, _socket, params, routed) => gateway.read('session.control.read', params, routed),
  /**
   * `_delivery_params` (gateway/session_bot.py:804-827), with the id rule of tools/bot_live_delivery.py:131-134,
   * then the target: a profile that is not running refuses `runtime_unavailable` (tui_gateway/methods_bot_relay.py:122).
   * The message runs as a turn of the target's Bot Chat (gateway/session_bot.py:954-1000, `handIn`). The call answers at
   * once, as `_admit` does, with the receipt `_result` builds (gateway/session_bot.py:480-512): `claimed`, as the turn has started.
   */
  'bot_relay.deliver': (gateway, _socket, params, routed) => {
    const { id, message } = params
    if (typeof id !== 'string' || !/^[0-9a-f]{32,64}$/.test(id) || typeof message !== 'string' || message.trim() === '') throw new Refused('invalid_params')
    const script = gateway.fixture.header.relay?.[routed] ?? { refuse: 'runtime_unavailable' }
    if ('refuse' in script) throw new Refused(script.refuse)
    return gateway.deliver(routed, id, message, script.reply, script.delay_ms ?? 0)
  },
  'image.attach_bytes': (gateway, socket, params, routed) => {
    const reason = attached(gateway, socket, params, routed)
    if (reason !== null) throw new Refused(reason)
    return gateway.stageImage(params, routed)
  },
  'file.attach': (gateway, socket, params, routed) => {
    const reason = attached(gateway, socket, params, routed)
    if (reason !== null) throw new Refused(reason)
    return gateway.stageFile(params, routed)
  }
}

/**
 * `session.transcript` (gateway/session_stored_reads.py). Oldest order answers the rows after it and a cursor that is
 * never null, so the page after the last row is empty. Latest order pages back from the newest row and ends in a null cursor.
 * A compaction row keeps its `row_kind` (gateway/session_transcript_rows.py:1-12).
 */
function transcriptPage(sessionId: string, stored: readonly Obj[], params: Obj): Obj {
  const { cursor, limit = 200, order = 'latest', subagent_id: subagent } = params
  if (!isInt(limit) || limit < 1 || limit > 500 || (order !== 'oldest' && order !== 'latest') || (subagent !== undefined && subagent !== null)) throw new Refused('invalid_params')
  const [, asked, count] = typeof cursor === 'string' ? /^(oldest|latest):(\d+)$/.exec(cursor) ?? [] : []
  if (cursor !== undefined && cursor !== null && asked !== order) throw new Refused('invalid_params')
  const read = Math.min(Number(count ?? 0), stored.length)
  const rows = order === 'oldest' ? stored.slice(read, read + limit) : stored.slice(Math.max(0, stored.length - read - limit), stored.length - read)
  const reached = read + rows.length
  return {
    session_id: sessionId, rows: rows.map(row => ({ row_kind: 'message', ...row })), reset: false,
    next_cursor: order === 'latest' && reached >= stored.length ? null : `${order}:${reached}`
  }
}

type ChatHandler = (gateway: ScriptedGateway, socket: Socket, params: Obj, routed: string, chat: EchoChat) => unknown

const CHAT_HANDLERS: Readonly<Record<string, ChatHandler>> = {
  'session.stats': () => { throw unknownMethod('session.stats') },
  'session.account_usage': gateway => {
    const canned = gateway.fixture.header.accountUsage
    if (canned === undefined) throw unknownMethod('session.account_usage')
    return canned
  },
  'session.resume': (gateway, socket, params, _routed, chat) => gateway.open(socket, chat, params),
  'session.events.since': (gateway, _socket, params, _routed, chat) => replayOf(chat, gateway.options.ringFrames, params, []).reply,
  /** gateway/session_controls.py:884-895 */
  'prompt.submit': (gateway, socket, params, routed, chat) => {
    if (!socket.subscriptions.has(chat.id)) throw new Refused('permission_denied')
    const inputId = params.submission_id || params.input_id
    if (!isText(inputId) || !gateway.staged(params.attachments, routed)) throw new Refused('invalid_params')
    return gateway.echo(chat, inputId, String(params.text ?? ''), routed)
  },
  'session.transcript': (_gateway, _socket, params, _routed, chat) => transcriptPage(chat.id, chat.rows, params),
  'model.options': (gateway, _socket, _params, _routed, chat) => gateway.modelMenu(chat.model),
  'complete.path': (gateway, _socket, params) => pathItems(gateway, params, () => {}),
  'config.get': (gateway, _socket, params, routed, chat) => {
    if (params.key !== 'approval_mode') throw new Refused('unsupported_command')
    return gateway.readApprovals(params, routed, chat)
  },
  'config.set': (gateway, _socket, params, routed, chat) => (params.key === 'approval_mode' ? gateway.setApprovals(params, routed, chat) : gateway.setYolo(params, routed, chat)),
  'session.mutate': (gateway, socket, params, routed, chat) => {
    if (params.operation === 'rename') return gateway.rename(socket, params, routed, chat)
    if (params.operation === 'archive') return gateway.archive(params, gateway.chatKept(chat))
    if (params.operation === 'delete') return gateway.remove(params, gateway.chatKept(chat))
    if (params.operation === 'sidebar') return gateway.sidebar(params, gateway.chatKept(chat))
    if (params.operation === 'workspace') return gateway.workspace(params, chat)
    if (params.operation !== 'branch') throw new Refused('unsupported_command')
    return gateway.branch(gateway.chatParent(chat), params, routed)
  },
  /** gateway/session_tui_ops.py:89-122, named by `default_save_filename` (hermes_cli/session_export.py:373-376). */
  'session.export': (gateway, socket, params, routed, chat) => {
    const { format = 'json' } = params
    if (exportParams(gateway, socket, params, routed) !== null || !['json', 'md', 'html'].includes(String(format))) throw new Refused('invalid_params')
    return { format, filename: `hermes_session_${chat.id}.${String(format)}`, content: chat.exported(String(format)) }
  },
  'session.detach': detach,
  'image.attach_bytes': (gateway, socket, params, routed, chat) => {
    if (!socket.subscriptions.has(chat.id)) throw new Refused('permission_denied')
    return gateway.stageImage(params, routed)
  },
  'file.attach': (gateway, socket, params, routed, chat) => {
    if (!socket.subscriptions.has(chat.id)) throw new Refused('permission_denied')
    return gateway.stageFile(params, routed)
  }
}

export class ScriptedGateway {
  readonly sessionId: string
  /** The profile a frame with no `profile` is for, and the one the story session lives in: the `is_default` row of the header's profiles. */
  readonly home: string
  /** What a socket reaches when nothing says otherwise: the header's `reach`, else every profile. */
  readonly reach: Reach
  readonly epoch: string
  readonly ring: Params[] = []
  readonly view: View
  readonly received: unknown[] = []
  readonly done: Promise<void>
  dials = 0
  step = 0
  finished = false
  branchesMade = 0

  private stored: readonly unknown[]
  private reads: Reads
  private readonly controls: Record<string, string> | null
  /** The bot's `approvals.mode`, from the header. Null: Hermes never says one, as an older Hermes does not. */
  private approvals: ApprovalMode | null
  /** The command rules of every profile, from the header's `rules`. null: the Hermes has no `/api/config` for Highwing to read, and `config.get` of `mtime` is refused. */
  readonly rules: RuleBook | null
  /** The side-task models of every profile, from the header's `taskModels`. null: the Hermes has neither route. */
  readonly taskModels: TaskModelBook | null
  private readonly profiles: Obj[]
  /** The same rows for the profile REST routes, whose delete takes a bot out of `profiles.list`. */
  readonly registry: ProfileRegistry = {
    rows: () => this.profiles,
    home: () => this.home,
    remove: name => void this.profiles.splice(0, this.profiles.length, ...this.profiles.filter(row => row.name !== name))
  }
  private readonly souls: Map<string, string>
  /** profile -> its installed skills, each turned on or off as `profiles.configure` last left it. */
  private readonly skills: Map<string, { readonly name: string; readonly description: string; readonly body: string; enabled: boolean }[]>
  private skillsElsewhere: Fixture['header']['skillsElsewhere']
  /** profile -> its cron store. The home profile's is `jobs`. */
  private readonly cronStores: Map<string, Obj[]>
  private readonly pictures = new Map<string, { readonly mime: string; readonly size: number; readonly data: string }>()
  private memory: MemoryBook | null = null
  private readonly thumbsRefused = new Set<string>()
  /**
   * `<profile> <slug>` for each thumb `pet.thumb` answered with a picture. Hermes keeps it on disk under the profile it ran as
   * and answers it again there with no `url` (agent/pet/store.py:63-70, :233-235).
   */
  private readonly thumbsKept = new Set<string>()
  private petTokens = 0
  private clash: { readonly title: string; left: number } | undefined
  private readonly botChats = new Map<string, EchoChat>()
  private readonly newChats = new Map<string, EchoChat>()
  private readonly branchChats: EchoChat[] = []
  private readonly removed = new Set<EchoChat>()
  /** profile -> its projects, from the header's `projects`, as `projects.create`, `.update` and `.delete` leave them. */
  private readonly projects = new Map<string, ProjectSeed[]>()
  private projectsMade = 0
  private readonly fate = { archived: false, pinned: false, removed: false }
  private readonly receipts = new Map<string, { readonly digest: string; readonly result: Obj }>()
  /** delivery id -> the receipt `bot_relay.deliver` answers for it now. */
  private readonly deliveries = new Map<string, Obj>()
  private readonly seeded: readonly EchoChat[]
  private readonly storyIsBotChatOf: string | null
  private readonly afterReply: (() => void)[] = []
  private readonly sockets = new Set<Socket>()
  private readonly stagedImages = new Set<string>()
  /** Each profile's takeover lease. `viewer` is the id of the person who holds it. */
  private readonly leases = new Map<string, { readonly holder: 'agent' | 'human'; readonly viewer: string | null; readonly epoch: number }>()
  /** The viewer ids `display.observe` minted on each socket. Hermes keeps them per connection. */
  private readonly viewerIds = new Map<Socket, Set<string>>()
  private minted = 0
  private readonly screens = new Map<string, { readonly running: boolean; readonly missing: readonly string[] }>()
  private readonly installing = new Set<string>()
  /** Each `display.install.sudo` request waiting for its answer: the profile it installs for, and the socket it asked. */
  private readonly sudoAsks = new Map<string, { readonly profile: string; readonly socket: Socket; readonly expire: () => void }>()
  private sudoAsked = 0
  private readonly rooms: ScriptedRooms | null
  /** The scheduled jobs `cron.manage` lists, rewritten by each run. null: no `cron` in the header. */
  private readonly jobs: Obj[] | null
  private jobsListed = false
  private jobsAdded = 0
  private readonly connectorCatalog: readonly { readonly slug: string; readonly name: string; readonly description: string; readonly category: string; readonly logo_url: string | null }[] | null
  private readonly connectorAccounts: HeldAccount[] | null
  private readonly signInUrl: string | null
  private readonly connectorOps = new Map<string, ConnectorOp>()
  private connectorOpSeq = 0
  private readonly vault: ScriptedVault | null
  private readonly backups: Map<string, Record<string, unknown>> | null
  private readonly mcp: ScriptedToolServers | null
  private readonly pluginRows: PluginState[] | null
  private readonly installedByProfile = new Map<string, PluginState[]>()
  private drop: Drop
  private delivered = 0
  private seqShift = 0
  private scheduled = false
  private settle!: { resolve(): void; reject(error: Error): void }

  constructor(readonly fixture: Fixture, readonly options: GatewayOptions) {
    this.sessionId = fixture.header.sessionId
    this.reach = fixture.header.reach ?? 'host'
    this.stored = fixture.header.stored
    this.reads = fixture.header.reads ?? {}
    this.controls = fixture.header.controls === undefined ? null : { ...fixture.header.controls }
    this.approvals = fixture.header.approvals ?? null
    this.drop = options.drop === null ? { at: 'spent' } : { at: 'armed', ...options.drop }
    const { models } = fixture.header
    this.view = {
      running: false, generation: 0, revision: 0, title: '', pending: fixture.header.pending ?? [], prompts: new Map(), requests: new Map(), connection: null,
      model: modelOf(isObject(models) ? models : undefined), deferred: null, switchesCommitted: 0, branchesCommitted: 0, turnsEnded: 0, yolo: fixture.header.yolo ?? null,
      info: { ...(fixture.header.hermes === '' ? {} : { version: fixture.header.hermes }), ...(fixture.header.info ?? {}) }, todos: fixture.header.todo_state ?? null
    }
    this.epoch = fixture.steps.map(epochOf).find(isText) ?? 'fixture-epoch'
    this.done = new Promise((resolve, reject) => { this.settle = { resolve, reject } })
    this.done.catch(() => {})
    const { profiles } = fixture.header
    this.profiles = isObject(profiles) && Array.isArray(profiles.profiles) ? profiles.profiles.filter(isObject) : []
    this.home = this.profiles.map(row => (row.is_default === true ? row.name : undefined)).find(isText) ?? 'default'
    this.rules = fixture.header.rules === undefined ? null : new RuleBook(fixture.header.rules, this.home)
    this.taskModels = fixture.header.taskModels === undefined ? null : new TaskModelBook(fixture.header.taskModels)
    this.memory = fixture.header.memory === undefined ? null : launchBookOf(fixture.header.memory)
    this.storyIsBotChatOf = fixture.header.homeBotChat === false ? null : this.home
    const seededChats = Object.entries(fixture.header.chats ?? {}).flatMap(([profile, seeds]) => seeds.map(seed => seeded(profile, seed)))
    for (const { name, canonical_session: named } of this.profiles) {
      const id = isObject(named) ? named.resolved_id || named.id : undefined
      if (!isText(name) || !isObject(named) || !isText(id) || name === this.storyIsBotChatOf) continue
      const seed = seededChats.find(chat => chat.id === id && chat.profile === name)
      const chat = seed ?? Object.assign(new EchoChat(id, name, BOT_CHAT, true), { pinned: true })
      if (seed === undefined && isText(named.preview)) chat.rows.push({ role: 'assistant', text: named.preview, timestamp: named.last_active ?? null, row_id: 1 })
      this.botChats.set(name, chat)
    }
    const botChats = new Set(this.botChats.values())
    this.seeded = seededChats.filter(chat => !botChats.has(chat))
    this.souls = new Map(Object.entries(fixture.header.souls ?? {}))
    this.skills = new Map(Object.entries(fixture.header.skills ?? {}).map(([profile, listed]) => [profile, listed.map(skill => ({ ...skill, enabled: skill.enabled !== false }))]))
    this.skillsElsewhere = fixture.header.skillsElsewhere
    const clash = fixture.header.configureClash
    this.clash = clash === undefined ? undefined : typeof clash === 'string' ? { title: clash, left: 1 } : { title: clash.title, left: clash.times }
    const served = this.profiles.flatMap(row => (isText(row.name) ? [row.name] : []))
    this.jobs = fixture.header.cron === undefined ? null : fixture.header.cron.jobs.map(job => ({ ...job }))
    // Each profile's store, with the home profile's being `jobs`, which the header's runs rewrite.
    this.cronStores = new Map([...Object.entries(fixture.header.cron?.profiles ?? {}).map(([profile, rows]) => [profile, rows.map(row => ({ ...row }))] as const), ...(this.jobs === null ? [] : [[this.home, this.jobs] as const])])
    const board = fixture.header.connectors
    this.connectorCatalog = board === undefined ? null : board.catalog.map(row => ({ slug: row.slug, name: row.name, description: row.description, category: row.category, logo_url: row.logo_url ?? null }))
    this.connectorAccounts = board === undefined ? null : board.accounts.map(row => ({ ...row }))
    this.signInUrl = board?.signInUrl ?? null
    this.rooms = fixture.header.groups === undefined ? null : new ScriptedRooms(fixture.header.groups, {
      clock: options.clock,
      profiles: served.length > 0 ? served : [this.home],
      broadcast: frame => {
        for (const socket of this.sockets) socket.peer.write(frame)
      },
      refuse: (reason, data) => { throw new Refused(reason, { code: 4001, message: reason, data: { reason, ...data } }) },
      unserved: method => {
        const unexpected = `the scripted gateway plays no ${method}`
        this.settle.reject(new Error(unexpected))
        throw new Refused(unexpected, { code: -32603, message: unexpected })
      }
    })
    // tui_gateway/methods_vault.py answers every failure with 5095 and its own words.
    this.vault = fixture.header.vault === undefined ? null : new ScriptedVault(fixture.header.vault, message => { throw new Refused(message, { code: 5095, message }) })
    const backups = fixture.header.backups
    this.backups = backups === undefined ? null : new Map(Object.entries(backups).map(([profile, config]) => [profile, { fallback_providers: [], ...config }]))
    const { mcp } = fixture.header
    this.mcp = mcp === undefined ? null : new ScriptedToolServers(mcp, (code, message) => { throw new Refused(message, { code, message }) })
    this.pluginRows = fixture.header.plugins?.map(seed => ({ ...seed, key: seed.key ?? seed.name })) ?? null
  }

  get latest(): number {
    return this.ring.at(-1)?.seq ?? 0
  }

  /** A new socket, opened with a ticket of that reach. The gateway speaks first (tui_gateway/ws.py:656-664). */
  accept(given: Peer, reach: Reach = this.reach): { text(text: string): void; closed(): void } {
    const { latencyMs = 0 } = this.options
    const peer = latencyMs > 0 ? repliesHeld(given, latencyMs, this.options.clock) : given
    const socket: Socket = { peer, reach, subscriptionId: `subscription-${++this.dials}`, subscriptions: new Map(), replayCursors: new Map() }
    this.sockets.add(socket)
    peer.write({
      jsonrpc: '2.0', method: 'event',
      params: { type: 'gateway.ready', payload: { skin: {}, change_events: true, heartbeat: true, replay_epoch: 'fixture-process', session_authority: true } }
    })
    return {
      text: text => {
        if (this.sockets.has(socket)) this.handle(socket, JSON.parse(text) as unknown)
      },
      closed: () => void this.sockets.delete(socket)
    }
  }

  private handle(socket: Socket, frame: unknown): void {
    this.received.push(frame)
    this.options.onReceived?.(frame)
    if (!isObject(frame)) return
    const { id, method } = frame
    if (typeof method !== 'string') return this.answered(socket, frame)
    // Answered by the read loop, ahead of every handler (tui_gateway/ws.py:710-714).
    if (method === 'gateway.ping') return socket.peer.write({ jsonrpc: '2.0', id, result: { ok: true } })
    const reply = this.dispatch(socket, method, frame.params ?? {})
    if ('result' in reply && reply.result instanceof Later) {
      const { ms, result } = reply.result
      this.options.clock.setTimeout(() => {
        if (this.sockets.has(socket)) socket.peer.write({ jsonrpc: '2.0', id, ...(result instanceof Refused ? { error: result.wire } : { result }) })
      }, ms)
    } else {
      socket.peer.write({ jsonrpc: '2.0', id, ...reply })
    }
    for (const publish of this.afterReply.splice(0)) publish()
    this.pump()
  }

  /**
   * The Connect apps board. The first status read stays initiated. The second settles and writes the account,
   * so a window can show the wait and then the new standing.
   */
  private connectors(method: string, params: Obj): unknown {
    const catalog = this.connectorCatalog
    const accounts = this.connectorAccounts
    const url = this.signInUrl
    if (catalog === null || accounts === null || url === null) throw unknownMethod(method)
    if (method === 'connectors.catalog') return { connectors: catalog }
    if (method === 'connectors.accounts') {
      const { connector } = params
      if (connector !== undefined && connector !== null && !isText(connector)) throw new Refused('invalid_params')
      return { accounts: connector === undefined || connector === null ? accounts : accounts.filter(row => row.connector === connector) }
    }
    if (method === 'connectors.accounts.remove') {
      if (!isText(params.connection_id)) throw new Refused('invalid_params')
      const at = accounts.findIndex(row => row.connection_id === params.connection_id)
      if (at < 0) throw new Refused('not_found')
      const [held] = accounts.splice(at, 1)
      return { connection_id: held?.connection_id, connector: held?.connector, status: 'removed' }
    }
    if (method === 'connectors.connect') return this.startSignIn(params, accounts, catalog, url)
    if (method === 'connectors.operation.status') return this.signInStatus(params, accounts, catalog)
    throw unknownMethod(method)
  }

  private ownsAccount(params: Obj): void {
    const owner = params.owner
    if (!isObject(owner)) throw new Refused('invalid_params')
    if (owner.type === 'account') return
    if (owner.type === 'session' && owner.session_id === this.sessionId) return
    throw new Refused('invalid_params')
  }

  private startSignIn(params: Obj, accounts: HeldAccount[], catalog: readonly { readonly slug: string }[], url: string): unknown {
    this.ownsAccount(params)
    const listed = params.connectors
    if (!Array.isArray(listed) || listed.length !== 1 || !isText(listed[0]) || !catalog.some(row => row.slug === listed[0])) throw new Refused('invalid_params')
    if (params.reconnect !== undefined && typeof params.reconnect !== 'boolean') throw new Refused('invalid_params')
    const slug = listed[0]
    const reconnect = params.reconnect === true
    const named = params.connection_id
    if (!reconnect && named !== undefined) throw new Refused('invalid_params')
    let connectionId: string | null = null
    if (reconnect) {
      if (named !== undefined && !isText(named)) throw new Refused('invalid_params')
      const held = accounts.find(row => row.connector === slug && (named === undefined || row.connection_id === named))
      if (held === undefined) throw new Refused('invalid_params')
      connectionId = held.connection_id
    }
    const seq = ++this.connectorOpSeq
    const opId = `op-${seq}`
    this.connectorOps.set(opId, { slug, url, connectionId, polls: 0 })
    return this.signInReply(opId, seq, false, slug, url, connectionId)
  }

  private signInStatus(params: Obj, accounts: HeldAccount[], catalog: readonly { readonly slug: string; readonly name: string }[]): unknown {
    this.ownsAccount(params)
    if (!isText(params.op_id)) throw new Refused('invalid_params')
    const op = this.connectorOps.get(params.op_id)
    if (op === undefined) throw new Refused('UNKNOWN_OPERATION', { code: 4004, message: 'No open operation with that op_id.', data: { reason: 'UNKNOWN_OPERATION' } })
    op.polls += 1
    // Hermes finds an account sign-in only while it is open (tools/connectors/live.py `get_by_op_id`), so the read after it connects is refused.
    if (op.polls >= 2) {
      this.upsertAccount(accounts, catalog, op)
      this.connectorOps.delete(params.op_id)
    }
    return this.signInReply(params.op_id, this.connectorOpSeq, false, op.slug, op.url, op.connectionId)
  }

  private signInReply(opId: string, seq: number, settled: boolean, slug: string, url: string, connectionId: string | null): unknown {
    return {
      op_id: opId,
      seq,
      deadline_at: this.options.clock.now() + 600_000,
      settled,
      targets: [{ name: slug, kind: 'connector', action: connectionId === null ? 'connect' : 'reconnect', state: settled ? 'connected' : 'initiated', connect_url: url }]
    }
  }

  private upsertAccount(accounts: HeldAccount[], catalog: readonly { readonly slug: string; readonly name: string }[], op: ConnectorOp): void {
    const id = op.connectionId ?? `conn-${op.slug}`
    const stamp = String(this.options.clock.now())
    const held = accounts.find(row => row.connection_id === id)
    if (held !== undefined) {
      held.status = 'active'
      held.active = true
      held.updated_at = stamp
      return
    }
    accounts.push({
      connection_id: id, connector: op.slug, status: 'active', label: catalog.find(row => row.slug === op.slug)?.name ?? op.slug,
      active: true, created_at: stamp, updated_at: stamp
    })
  }

  /**
   * `AuthorityConnection.dispatch` (gateway/session_controls.py:313-410): the profile the frame
   * names, then the closed key set, then the handler, then its refusal. A method nobody declares
   * is JSON-RPC's -32601.
   */
  private dispatch(socket: Socket, method: string, raw: unknown): { result: unknown } | { error: WireError } {
    // A Hermes without the bot relay declares none of its methods, so no param check is reached.
    if (method.startsWith('bot_relay.') && this.fixture.header.relay === undefined) return { error: unknownMethod(method).wire }
    if (method === 'complete.path' && this.fixture.header.paths === undefined) return { error: unknownMethod(method).wire }
    if (method === 'session.active_list' && this.fixture.header.activeList === false) return { error: unknownMethod(method).wire }
    // The screen's calls reach only the legacy handlers, which a socket with no interactive grant does not.
    if (method.startsWith('display.') && (this.fixture.header.display === undefined || socket.reach === 'profile')) return { error: unknownMethod(method).wire }
    if (method.startsWith('groups.')) return this.rooms === null ? { error: unknownMethod(method).wire } : this.group(this.rooms, method, raw)
    if (!isObject(raw)) return refusal('invalid_params')
    const { profile, ...unscoped } = raw
    const named = isText(profile)
    // gateway/session_controls.py:197-223: only a host-scoped socket reaches a profile other than its own, and only one this gateway serves.
    if (named && profile !== this.home && (socket.reach === 'profile' || !this.profiles.some(row => row.name === profile))) return refusal('profile_mismatch')
    const routed = named ? profile : this.home
    // gateway/session_controls.py:336-349: the strict session verbs never carried the key, so it is dropped before their key check.
    const params = named && PROFILE_IMPLICIT.has(method) ? unscoped : raw
    const fields = checkParams(method, params)
    if (fields !== undefined && fields.length > 0) return refusal('invalid_params', { fields })
    // No board: the four window reads are unknown, and connect stays on the story for the in-turn card's Try again.
    if (method === 'connectors.connect' ? this.connectorAccounts !== null : CONNECTOR_READS.has(method)) {
      if (this.connectorAccounts === null) return { error: unknownMethod(method).wire }
      try {
        return { result: this.connectors(method, params) }
      } catch (error) {
        if (error instanceof Refused) return { error: error.wire }
        throw error
      }
    }
    // `llm.oneshot` only borrows a chat's model through its `session_id`, so it is never a call of that chat.
    const chat = method === 'llm.oneshot' ? undefined : this.echoChats().find(held => held.id === params.session_id && held.profile === routed)
    const handler = HANDLERS[method]
    if (handler === undefined && fields === undefined) return { error: { code: -32601, message: `unknown method: ${method}`, data: { reason: 'unknown_method' } } }
    try {
      if (chat !== undefined) return { result: this.chat(socket, method, params, routed, chat) }
      return { result: handler === undefined ? this.story(socket, method, params, routed) : handler(this, socket, params, routed) }
    } catch (error) {
      if (error instanceof Refused) return { error: error.wire }
      throw error
    }
  }

  /** `dispatch_group_control` (gateway/session_group_controls.py:62-80): a group belongs to the socket's own profile. */
  private group(rooms: ScriptedRooms, method: string, raw: unknown): { result: unknown } | { error: WireError } {
    if (!isObject(raw)) return refusal('invalid_params')
    const { profile, ...params } = raw
    if (profile !== undefined && profile !== null && profile !== this.home) return refusal('profile_mismatch')
    const fields = checkParams(method, params)
    if (fields !== undefined && fields.length > 0) return refusal('invalid_params', { fields })
    try {
      return { result: rooms.call(method, params) }
    } catch (error) {
      if (error instanceof Refused) return { error: error.wire }
      throw error
    }
  }

  /**
   * `image.attach_bytes` (gateway/session_images.py): stages the image under the profile's `cache/images` and queues
   * nothing. Only a `prompt.submit` that names the path sends it.
   */
  stageImage(params: Obj, routed: string): Obj {
    if (Object.values(params).some(value => typeof value !== 'string')) throw new Refused('invalid_params')
    const bytes = decoded(String(params.content_base64 || params.data || ''), IMAGE_MAX_BYTES)
    if (bytes === null) throw new Refused('invalid_params')
    const hint = String(params.ext ?? '').trim().toLowerCase().replace(/^\./, '')
    const ext = suffixOf(String(params.filename ?? '')) || (hint === '' ? '' : `.${hint}`)
      || (IMAGE_MAGIC.find(({ at, bytes: magic }) => magic.every((byte, index) => bytes[at + index] === byte))?.ext ?? '.png')
    const mime = EXT_MIME[ext]
    if (mime === undefined) throw new Refused('invalid_params')
    const name = `upload-${this.stagedImages.size + 1}${ext}`
    const path = `/hermes/${routed}/cache/images/${name}`
    this.stagedImages.add(path)
    return { attached: true, path, mime, name, count: 1, remainder: '', text: `[User attached image: ${name}]`, bytes: bytes.byteLength }
  }

  /** `file.attach` with an inline `data_url` (gateway/session_ancillary.py:139-180, tui_gateway/prompt_attachments.py:278-330). */
  stageFile(params: Obj, routed: string): Obj {
    if (Object.values(params).some(value => typeof value !== 'string')) throw new Refused('invalid_params')
    const payload = /^data:[^;,]*(?:;[^;,=]+=[^;,]+)*;base64,(.*)$/is.exec(String(params.data_url ?? ''))?.[1]
    const bytes = payload === undefined ? null : decoded(payload, FILE_MAX_BYTES)
    if (bytes === null) throw new Refused('invalid_params')
    const name = String(params.name || 'attachment').replace(/[\\/]/g, '_')
    const path = `/hermes/${routed}/attachments/${name}`
    return { attached: true, name, path, ref_path: path, ref_text: `@file:${path}`, uploaded: true }
  }

  /** Whether every attachment a submit names is an image this gateway staged for that profile. Absent or empty: nothing to check. */
  staged(attachments: unknown, routed: string): boolean {
    if (attachments === undefined || attachments === null) return true
    return Array.isArray(attachments) && attachments.length <= 10 && attachments.every(held =>
      isObject(held) && isText(held.path) && this.stagedImages.has(held.path) && held.path.startsWith(`/hermes/${routed}/`))
  }

  /**
   * A viewer's answer to a server request. Hermes settles the request only for a socket attached to
   * its session, sends no reply, and drops an answer nothing waits for
   * (gateway/session_server_requests.py:53-96). The story fails on one it did not expect, so a client
   * that answers what it should leave open fails its replay.
   */
  private answered(socket: Socket, frame: Obj): void {
    const step = this.fixture.steps[this.step]
    const id = String(frame.id)
    if (this.sudoAnswered(socket, id, frame)) return
    const problem = ((): string | null => {
      if (step === undefined || !('answer' in step)) return 'it waits for no answer'
      if (step.answer !== id) return `it waits for the answer to ${step.answer}`
      if (!socket.subscriptions.has(this.sessionId)) return 'the socket has not attached the session'
      if (!this.view.requests.has(id)) return 'that request is not open'
      if ('error' in step) return isObject(frame.error) && frame.error.code === step.error.code ? null : `it waits for error ${step.error.code}`
      return 'result' in frame && sameAnswer(step.result, frame.result) ? null : `it waits for the result ${JSON.stringify(step.result)}`
    })()
    if (problem !== null) return this.settle.reject(new Error(`the story did not expect this answer to ${id} at step ${this.step}: ${problem}`))
    this.view.requests.delete(id)
    this.step++
    this.pump()
  }

  transcript(params: Obj): Obj {
    return transcriptPage(this.sessionId, this.stored.filter(isObject), params)
  }

  awaits(method: string): boolean {
    const step = this.fixture.steps[this.step]
    return step !== undefined && 'await' in step && step.await === method
  }

  /** A read of the story session, answered as the story's latest `reads` say. One they never name is an unknown method. */
  read(method: keyof Reads, params: Obj, routed: string): unknown {
    if (!Object.hasOwn(this.reads, method)) throw unknownMethod(method)
    if (!strings(['session_id', 'profile'])(params)) throw new Refused('invalid_params')
    this.authorize(params, routed)
    return this.reads[method]
  }

  /** Whether the frame is for the story session, on the profile it lives in. */
  plays(params: Obj, routed: string): boolean {
    return params.session_id === this.sessionId && routed === this.home && !this.fate.removed
  }

  /** Whether the home profile's live list names the story. A removed chat is in no list, and an archived one only in a list that asks for hidden chats. */
  storyListed(hidden: boolean): boolean {
    return !this.fate.removed && (hidden || !this.fate.archived)
  }

  storyPinned(): boolean {
    return this.fate.pinned
  }

  /** The profile a session lives in, or undefined for a session this gateway does not have. */
  profileOf(sessionId: string): string | undefined {
    return sessionId === this.sessionId ? this.home : this.echoChats().find(chat => chat.id === sessionId)?.profile
  }

  private echoChats(): EchoChat[] {
    return [...this.botChats.values(), ...this.seeded, ...this.newChats.values(), ...this.branchChats].filter(chat => !this.removed.has(chat))
  }

  /**
   * Live lists only running chats, where Hermes lists every open one (gateway/session_live_listing.py:77-100). An archived
   * chat is only in a live list that asks for hidden chats, and never in a stored one.
   */
  listed(routed: string, scope: 'live' | 'stored', hidden: boolean, picker: boolean): Obj {
    const chats = this.echoChats().filter(chat =>
      chat.profile === routed && (hidden || !chat.hidden) && (scope === 'stored' || chat.running) && (!chat.archived || (hidden && scope === 'live')))
    const rows = chats.map(chat => chat.listRow(picker)).sort((a, b) => Number(b.last_active_at ?? b.started_at ?? 0) - Number(a.last_active_at ?? a.started_at ?? 0))
    return scope === 'live' ? { sessions: rows, scope } : { sessions: rows.map(row => ({ ...row, running: false })), scope, next_cursor: null }
  }

  /**
   * The live chats of the routed profile with their turn's status. The story holds its turn open while an approval or a
   * request waits on the user (gateway/session_active_list.py:15-24).
   */
  activeRows(routed: string): readonly Obj[] {
    const chats = this.echoChats().filter(chat => chat.profile === routed && chat.running && !chat.archived).map(chat => chat.activeRow())
    if (routed !== this.home || !this.view.running || !this.storyListed(true)) return chats
    const status = this.view.prompts.size > 0 || this.view.requests.size > 0 ? 'waiting' : 'working'
    const story = { current: false, id: this.sessionId, session_key: this.sessionId, last_active: 0, started_at: 0, message_count: 0, model: '', preview: '', title: this.view.title, source: 'gui', status }
    return [story, ...chats]
  }

  /** `authority.authorize` for the story session (gateway/session_authority.py:225-229). */
  authorize(params: Obj, routed: string): void {
    if (!this.plays(params, routed)) throw new Refused('not_found')
  }

  private chat(socket: Socket, method: string, params: Obj, routed: string, chat: EchoChat): unknown {
    const handler = CHAT_HANDLERS[method]
    if (handler === undefined) throw new Refused('unsupported_command')
    return handler(this, socket, params, routed, chat)
  }

  story(socket: Socket, method: string, params: Obj, routed: string): unknown {
    for (const check of STORY_CHECKS[method] ?? ANY_STORY_CALL) {
      const reason = check(this, socket, params, routed)
      if (reason !== null) throw new Refused(reason)
    }
    const step = this.fixture.steps[this.step]
    if (step === undefined || !('await' in step) || step.await !== method) {
      const waiting = step !== undefined && 'await' in step ? `it waits for ${step.await}` : step !== undefined && 'answer' in step ? `it waits for an answer to ${step.answer}` : 'it waits for no call'
      const unexpected = `the story did not expect ${method} at step ${this.step}: ${waiting}`
      this.settle.reject(new Error(unexpected))
      throw new Refused(unexpected, { code: -32603, message: unexpected })
    }
    this.step++
    if (step.error !== undefined) throw new Refused(step.error.message, step.error)
    AFTER[method]?.(this.view, params, step.reply)
    if (method === 'session.mutate' || method === 'rollback.restore') this.publishReceipt()
    for (let next = this.fixture.steps[this.step]; next !== undefined && 'reads' in next; next = this.fixture.steps[this.step]) this.play(next)
    return step.reply
  }

  /**
   * A committed mutation publishes its receipt as `session.updated` before the reply goes out
   * (gateway/session_mutations.py:347-352, as `commitModel` does), so the steps after a `session.mutate`
   * step up to the next awaited call play now. Played after the reply they would race the client's next call.
   * A whole-folder restore commits its rewind the same way before it answers (gateway/session_tui_ops.py:350-375).
   */
  private publishReceipt(): void {
    for (let next = this.fixture.steps[this.step]; next !== undefined && !('await' in next || 'answer' in next); next = this.fixture.steps[this.step]) this.play(next)
  }

  storyParent(): Parent {
    const { view } = this
    const title = view.title || this.listedTitle()
    return {
      id: this.sessionId, profile: this.home, title, rows: activeRows(this.stored.filter(isObject)),
      generation: view.generation, busy: view.running || view.pending.length > 0, revision: view.revision,
      commit: result => {
        view.revision++
        view.branchesCommitted++
        this.branchesMade++
        this.emit('session.info', { revision: view.revision, title, running: view.running })
        this.emit('session.updated', { ...result, revision: view.revision })
        return view.revision
      }
    }
  }

  chatParent(chat: EchoChat): Parent {
    return {
      id: chat.id, profile: chat.profile, title: chat.title, rows: chat.rows, generation: chat.generation, busy: chat.running, revision: chat.revision,
      commit: result => {
        chat.revision++
        this.branchesMade++
        this.say(chat, 'session.info', { revision: chat.revision, title: chat.title, running: chat.running })
        this.say(chat, 'session.updated', { ...result, revision: chat.revision })
        return chat.revision
      }
    }
  }

  storyKept(): Kept {
    const { view, fate } = this
    return {
      revision: view.revision, generation: view.generation, busy: view.running || view.pending.length > 0,
      flag: (name, on) => {
        fate[name] = on
        this.emit('session.info', { revision: ++view.revision, title: view.title || this.listedTitle(), running: view.running })
        return view.revision
      },
      remove: () => { fate.removed = true }
    }
  }

  chatKept(chat: EchoChat): Kept {
    return {
      revision: chat.revision, generation: chat.generation, busy: chat.running,
      flag: (name, on) => {
        chat[name] = on
        // A pin unhides a chat, all but the Bot Chat Hermes keeps hidden.
        if (name === 'pinned' && on && !(chat.hidden && chat.title === BOT_CHAT)) chat.hidden = false
        this.say(chat, 'session.info', { revision: ++chat.revision, title: chat.title, running: chat.running })
        return chat.revision
      },
      remove: () => void this.removed.add(chat)
    }
  }

  /** `archive`, a metadata write: no busy gate and no generation, fenced by the revision. */
  archive(params: Obj, held: Kept): unknown {
    const reason = mutationReason(params)
    if (reason !== null) throw new Refused(reason)
    if (params.expected_revision !== held.revision) throw fenced('revision_conflict', held)
    const archived = (params.payload as Obj).archived === true
    return { session_id: params.session_id, operation: 'archive', revision: held.flag('archived', archived) }
  }

  /** `sidebar`, a metadata write as `archive` is. Of its fields only `pinned` is played. */
  sidebar(params: Obj, held: Kept): unknown {
    const reason = mutationReason(params)
    if (reason !== null) throw new Refused(reason)
    const payload = params.payload as Obj
    if (Object.keys(payload).some(key => key !== 'pinned')) throw new Refused('unsupported_command')
    if (params.expected_revision !== held.revision) throw fenced('revision_conflict', held)
    return { session_id: params.session_id, operation: 'sidebar', revision: held.flag('pinned', payload.pinned === true) }
  }

  /** `delete`: fenced by the revision and the generation, and refused while a turn runs or a message waits. The chat is then in no list and cannot be resumed. */
  remove(params: Obj, held: Kept): unknown {
    const reason = mutationReason(params)
    if (reason !== null) throw new Refused(reason)
    if (params.expected_revision !== held.revision) throw fenced('revision_conflict', held)
    if (params.expected_generation !== held.generation) throw fenced('stale_generation', held)
    if (held.busy) throw new Refused('session_busy')
    held.remove()
    return { session_id: params.session_id, operation: 'delete' }
  }

  /** `workspace`, fenced by the generation and refused while a turn runs (gateway/session_mutations.py:20,154). Hermes pushes the new folder in a session.info. */
  workspace(params: Obj, chat: EchoChat): unknown {
    const reason = mutationReason(params)
    if (reason !== null) throw new Refused(reason)
    if (params.expected_generation !== chat.generation) throw fenced('stale_generation', this.chatKept(chat))
    if (chat.running) throw new Refused('session_busy')
    chat.cwd = String((params.payload as Obj).cwd)
    chat.revision++
    this.say(chat, 'session.info', { revision: chat.revision, cwd: chat.cwd, running: chat.running })
    return { session_id: chat.id, operation: 'workspace', revision: chat.revision }
  }

  /** `rename`, a metadata write: no busy gate and no generation (gateway/session_mutations.py:18,212). */
  rename(socket: Socket, params: Obj, routed: string, chat: EchoChat): unknown {
    const reason = mutation(this, socket, params, routed)
    if (reason !== null) throw new Refused(reason)
    chat.title = String((params.payload as Obj).title)
    chat.revision++
    this.say(chat, 'session.info', { revision: chat.revision, title: chat.title, running: chat.running })
    return { session_id: chat.id, operation: 'rename', revision: chat.revision }
  }

  private listedTitle(): string {
    const { list } = this.fixture.header
    const rows = isObject(list) && Array.isArray(list.sessions) ? list.sessions.filter(isObject) : []
    const title = rows.find(row => row.session_id === this.sessionId)?.title
    return typeof title === 'string' ? title : ''
  }

  /**
   * `session.mutate` with operation `branch` (persistence/authority/runtime.py:299-310, persistence/sqlite/authority/_mutation_publish.py:60-79),
   * checked in the handler's order: the params, the receipt, the fences, an idle session, then the cut.
   */
  branch(parent: Parent, params: Obj, routed: string): unknown {
    const { request_id: requestId, expected_revision: revision, expected_generation: generation, payload } = params
    if (this.fixture.header.branches !== true) throw new Refused('invalid_params')
    if (!isText(requestId) || !isInt(revision) || !isInt(generation) || !isObject(payload)) throw new Refused('invalid_params')
    const { through_message_id: through, title, ...others } = payload
    const wrongThrough = through !== undefined && !(isInt(through) && through > 0)
    if (Object.keys(others).length > 0 || wrongThrough || (title !== undefined && !isText(title))) throw new Refused('invalid_params')
    // runtime.py:90-96: the digest covers both fences, so a resend under the same id with other fences is not a retry.
    const key = JSON.stringify([routed, parent.id, requestId])
    const digest = canonical({ operation: 'branch', payload, expected_revision: revision, expected_generation: generation })
    const receipt = this.receipts.get(key)
    if (receipt !== undefined) {
      if (receipt.digest !== digest) throw new Refused('admission_conflict')
      return receipt.result
    }
    const fenced = (reason: string) => new Refused(reason, { code: 4001, message: reason, data: { reason, revision: parent.revision, execution_generation: parent.generation } })
    if (revision !== parent.revision) throw fenced('revision_conflict')
    if (generation !== parent.generation) throw fenced('stale_generation')
    if (parent.busy) throw new Refused('session_busy')
    const copied = through === undefined ? parent.rows : rowsThrough(parent.rows, through)
    if (copied === null) throw new Refused('invalid_params')
    const child = new EchoChat(`branch-${routed}-${this.branchChats.length + 1}`, routed, isText(title) ? title : this.nextTitle(parent.title, routed))
    let next = 0
    child.rows.push(...copied.map(row => (isInt(row.row_id) ? { ...row, row_id: ++next } : row)))
    child.parent = parent.id
    child.startedAt = this.options.clock.now() / 1000
    this.branchChats.push(child)
    const result = { session_id: parent.id, operation: 'branch', branched_session_id: child.id, copied_messages: copied.length }
    const committed = { ...result, revision: parent.commit(result) }
    this.receipts.set(key, { digest, result: committed })
    return committed
  }

  private nextTitle(parent: string, routed: string): string {
    if (parent === '') return ''
    const taken = new Set(this.echoChats().filter(chat => chat.profile === routed).map(chat => chat.title))
    const [, base = parent, n = '1'] = /^(.*) #(\d+)$/.exec(parent) ?? []
    for (let at = Number(n) + 1; ; at++) if (!taken.has(`${base} #${at}`)) return `${base} #${at}`
  }

  branchRows(routed: string, picker: boolean): Obj[] {
    return this.branchChats.filter(chat => chat.profile === routed).map(chat => ({ ...chat.listRow(picker), running: false }))
  }

  /**
   * `session.mutate` with operation `model` (gateway/session_mutations.py, gateway/session_mutation_model.py),
   * checked in the handler's order. During a turn the switch waits for the turn to end.
   */
  switchModel(params: Obj, routed: string): unknown {
    const { view } = this
    const { expected_revision: revision, expected_generation: generation, payload } = params
    if (!isText(params.request_id) || !isInt(revision) || !isInt(generation) || !isObject(payload)) throw new Refused('invalid_params')
    this.authorize(params, routed)
    // gateway/session_controls.py:915-920: both refusals carry the fresh fences.
    const fenced = (reason: string) => new Refused(reason, { code: 4001, message: reason, data: { reason, revision: view.revision, execution_generation: view.generation } })
    if (revision !== view.revision) throw fenced('revision_conflict')
    if (generation !== view.generation) throw fenced('stale_generation')
    const asked = modelOf(payload)
    const models = this.fixture.header.models
    const known = asked !== null && isObject(models) && offered(models).some(({ model, provider }) =>
      model === asked.model && (asked.provider === null || asked.provider === provider))
    if (asked === null || !known) throw new Refused('invalid_params')
    if (view.running) {
      view.deferred = asked
      return { ...this.receipt(asked), status: 'deferred', execution_generation: view.generation }
    }
    if (this.guards(asked) && payload.confirm !== tokenFor(asked)) return { session_id: this.sessionId, operation: 'model', ...this.confirmation(asked) }
    return this.commitModel(asked)
  }

  private yoloAt(yolo: boolean): boolean | null {
    return this.fixture.header.yolo === undefined ? null : yolo
  }

  /**
   * `config.get` for key `approval_mode`, the bot's `approvals.mode` (gateway/session_config.py:87-108). It is the only word
   * of it: an attach reply's `info.yolo` is the chat's own flag alone (gateway/session_local.py:576-578). One mode serves every bot here.
   */
  readApprovals(params: Obj, routed: string, chat: EchoChat | null): unknown {
    if (this.approvals === null) throw this.noApprovals('config.get', chat)
    if (Object.keys(params).some(key => !['session_id', 'profile', 'key'].includes(key))) throw new Refused('invalid_params')
    if (chat === null) this.authorize(params, routed)
    return { value: this.approvals }
  }

  /** `config.get` for key `mtime` (gateway/session_config.py:96-98): the profile's config.yaml, which a PUT of `/api/config` changes. */
  configStamp(params: Obj, routed: string): unknown {
    if (Object.keys(params).some(key => !['session_id', 'profile', 'key'].includes(key))) throw new Refused('invalid_params')
    if (params.session_id !== undefined && params.session_id !== null) this.authorize(params, routed)
    return { mtime: this.rules?.stamp(routed) ?? null, mcp_rev: 0 }
  }

  /**
   * `config.set` for key `approval_mode`, as `/approvals <mode>` writes it (gateway/session_tui_config.py:202-203,337-350). It sends no session.info.
   * With no session it writes the profile the frame names, as the per-profile route's `@_profile_scoped` config.set does (tui_gateway/methods_config_set.py:342, :589).
   */
  setApprovals(params: Obj, routed: string, chat: EchoChat | null): unknown {
    if (this.approvals === null) throw this.noApprovals('config.set', chat)
    if (Object.keys(params).some(key => !['session_id', 'profile', 'key', 'value'].includes(key))) throw new Refused('invalid_params')
    if (chat === null && !(params.session_id === undefined && this.profiles.some(row => row.name === routed))) this.authorize(params, routed)
    const mode = APPROVAL_MODES.find(known => known === params.value)
    if (mode === undefined) throw new Refused('invalid_params')
    this.approvals = mode
    return { key: 'approvals.mode', value: mode }
  }

  /** What a Hermes with no approval mode answers: the refusal it gives the call anyway, so a header without one plays as before. */
  private noApprovals(method: 'config.get' | 'config.set', chat: EchoChat | null): Error {
    if (chat !== null && method === 'config.get') return new Refused('unsupported_command')
    const served = method === 'config.get' ? this.controls !== null : this.controls !== null || this.fixture.header.yolo !== undefined
    return served ? new Refused('invalid_params') : unknownMethod(method)
  }

  /**
   * `config.set` for key `yolo` (gateway/session_tui_config.py:187-193,357-377, gateway/session_busy_controls.py:30-44,134-166).
   * It sets this chat's flag and sends no session.info, so the reply is all a client hears. A missing value, which Hermes takes
   * as a toggle, is refused: Highwing always names the state.
   */
  setYolo(params: Obj, routed: string, chat: EchoChat | null): unknown {
    if (this.fixture.header.yolo === undefined) throw unknownMethod('config.set')
    if (params.key !== 'yolo') throw new Refused('invalid_params')
    if ('scope' in params) {
      if (params.scope === 'global') {
        const message = 'Highwing wrote the global YOLO: config.set with scope "global" flips the whole profile'
        this.settle.reject(new Error(message))
        throw new Refused(message, { code: -32603, message })
      }
      throw new Refused('invalid_params')
    }
    if (Object.keys(params).some(key => !['session_id', 'profile', 'key', 'value'].includes(key))) throw new Refused('invalid_params')
    if (!isText(params.session_id)) throw new Refused('invalid_params')
    if (chat === null) this.authorize(params, routed)
    const word = typeof params.value === 'string' ? params.value.trim().toLowerCase() : undefined
    if (word === undefined || !Object.hasOwn(YOLO_WORDS, word)) throw new Refused('invalid_params')
    if (this.fixture.header.yoloDenied === true) throw new Refused('permission_denied')
    const on = YOLO_WORDS[word] === true
    if (chat === null) this.view.yolo = on
    else chat.yolo = on
    return { key: 'yolo', value: on ? '1' : '0', scope: 'session' }
  }

  private guards({ model }: Model): boolean {
    return this.fixture.header.guarded?.includes(model) ?? false
  }

  /** gateway/session_mutation_model.py:351-387: nothing is applied until the pick comes back with `confirm`. */
  private confirmation({ model, provider }: Model): Obj {
    return {
      status: 'confirmation_required', confirm_required: true, confirm: tokenFor({ model, provider }), target_model: model,
      ...(provider === null ? {} : { target_provider: provider }), confirm_message: `${model} costs more per message.`
    }
  }

  /** gateway/session_deferred_pick.py:120-134: a guarded held pick is asked at the turn boundary, not applied. */
  private landDeferred(model: Model): void {
    this.view.deferred = null
    if (!this.guards(model)) return void this.commitModel(model)
    const committed = this.view.model
    this.emit('session.updated', {
      session_id: this.sessionId, operation: 'model', ...this.confirmation(model),
      payload: { model: model.model, ...(model.provider === null ? {} : { provider: model.provider }) },
      ...(committed === null ? {} : { committed_model: committed.model, ...(committed.provider === null ? {} : { committed_provider: committed.provider }) })
    })
  }

  private receipt({ model, provider }: Model): Obj {
    return { session_id: this.sessionId, operation: 'model', model, ...(provider === null ? {} : { provider }), revision: this.view.revision }
  }

  /** gateway/session_mutations.py:347-352: session.info names the model, then the receipt goes out as session.updated. */
  private commitModel(model: Model): Obj {
    const { view } = this
    view.revision++
    view.switchesCommitted++
    // persistence/sqlite/authority/_runtime_picks.py:38-47: committing a policy moves the generation.
    view.generation++
    view.model = model
    view.deferred = null
    const receipt = { ...this.receipt(model), execution_generation: view.generation }
    const { model: name, provider } = model
    this.emit('session.info', { model: name, ...(provider === null ? {} : { provider }), revision: view.revision, title: view.title, running: view.running })
    this.emit('session.updated', receipt)
    return receipt
  }

  private emit(type: string, payload: Obj): void {
    const params = { type, session_id: this.sessionId, replay_epoch: this.epoch, seq: this.latest + 1, payload }
    this.seqShift++
    this.ring.push(params)
    for (const socket of this.viewers()) socket.peer.write({ jsonrpc: '2.0', method: 'event', params })
  }

  /**
   * `session.resume` (gateway/session_controls.py:659-769) over `SessionAuthority.attach`
   * (gateway/session_authority.py:373-420): the frames after the socket's replay cursor are written
   * before it joins the fanout, and the snapshot is read at the watermark that follows them.
   */
  attach(socket: Socket, params: Obj): unknown {
    this.releaseHeld()
    const replayFrom = socket.replayCursors.get(this.sessionId)
    socket.replayCursors.delete(this.sessionId)
    if (replayFrom !== undefined && !socket.subscriptions.has(this.sessionId)) {
      for (const frame of this.ring) if (frame.seq > replayFrom) socket.peer.write({ jsonrpc: '2.0', method: 'event', params: frame })
    }
    socket.subscriptions.set(this.sessionId, socket.subscriptionId)
    const { view } = this
    return snapshotOf({
      id: this.sessionId, rows: this.stored, ring: this.ring, epoch: this.epoch, running: view.running, generation: view.generation,
      revision: view.revision, title: view.title, model: view.model, yolo: view.yolo, info: view.info, pending: view.pending, prompts: [...view.prompts.values()],
      openRequests: this.openRequestList(), connection: view.connection, todos: view.todos,
      ...(this.fixture.header.paths?.cwd === undefined ? {} : { cwd: this.fixture.header.paths.cwd })
    }, socket.subscriptionId, params)
  }

  /**
   * `session.resume` for a chat beside the story. Its turns end before the next frame is read, so
   * it runs only while a seeded approval waits.
   */
  open(socket: Socket, chat: EchoChat, params: Obj): unknown {
    socket.subscriptions.set(chat.id, socket.subscriptionId)
    return snapshotOf({
      id: chat.id, rows: chat.shown === null || chat.shown >= chat.rows.length ? chat.rows : trimmed(chat.rows.slice(-chat.shown)), ring: chat.ring, epoch: chat.epoch, running: chat.running, generation: chat.generation,
      revision: chat.revision, title: chat.title, model: chat.model, yolo: this.yoloAt(chat.yolo), info: {}, pending: [], prompts: chat.asking === null ? [] : [chat.asking], openRequests: [], connection: null, todos: null,
      ...(chat.cwd === null ? {} : { cwd: chat.cwd })
    }, socket.subscriptionId, params)
  }

  /** The routed profile's Bot Chat, attached, or undefined when it has none. */
  botChat(socket: Socket, routed: string): unknown {
    const chat = this.botChats.get(routed)
    if (chat !== undefined) return this.open(socket, chat, {})
    return this.botChatId(routed) === undefined ? undefined : this.attach(socket, {})
  }

  newBotChat(routed: string): EchoChat {
    const chat = new EchoChat(`bot-chat-${routed}`, routed, BOT_CHAT, true)
    this.botChats.set(routed, chat)
    return chat
  }

  /** An untitled create makes a new, empty chat in the routed profile. A retry with the same `request_id` gets the chat the first one made (gateway/session_local.py:308, :365). */
  newChat(routed: string, requestId: unknown, cwd: unknown): EchoChat {
    const key = isText(requestId) ? JSON.stringify([routed, requestId]) : null
    const held = key === null ? undefined : this.newChats.get(key)
    if (held !== undefined) return held
    const chat = new EchoChat(`chat-${routed}-${this.newChats.size + 1}`, routed, '')
    if (isText(cwd)) chat.cwd = cwd
    this.newChats.set(key ?? chat.id, chat)
    return chat
  }

  /** A Bot Chat archived on purpose is retired, so a title lookup skips it. */
  private botChatId(profile: string): string | undefined {
    if (profile === this.storyIsBotChatOf) return this.storyListed(false) ? this.sessionId : undefined
    const chat = this.botChats.get(profile)
    return chat === undefined || chat.archived || this.removed.has(chat) ? undefined : chat.id
  }

  /** The reply rows of `session.list {title: 'Bot Chat'}` (gateway/session_controls.py:617-638): the one session with that title, or none. */
  titledRows(routed: string): readonly Obj[] {
    const id = this.botChatId(routed)
    if (id === undefined) return []
    return [{ session_id: id, id, resolved_id: id, title: BOT_CHAT, root_title: BOT_CHAT, source: 'gui', started_at: null, message_count: 0, running: false }]
  }

  /**
   * One turn of a chat beside the story, published after the receipt as `SessionAuthority` publishes a turn
   * (gateway/session_authority.py:484-495 for the queue row, :1239 for the start). The reply names
   * the profile the frame was routed by, so a test reads which bot the message ran as.
   */
  echo(chat: EchoChat, inputId: string, text: string, routed: string): unknown {
    const generation = ++chat.generation
    const admission = {
      admission_id: `${chat.id}-admission-${generation}`, ref: { profile_id: routed, session_id: chat.id }, sequence: generation,
      status: 'queued', outcome: null, authority_epoch: 1, execution_generation: null
    }
    const turn = { authority_epoch: 1, execution_generation: generation, admission_id: admission.admission_id }
    const said = `${routed}: ${text}`
    const timestamp = this.options.clock.now() / 1000
    const first = chat.nextRowId
    const reply = () => {
      this.say(chat, 'message.delta', { text: said, segment: 0, offset: 0 }, turn)
      chat.rows.push({ role: 'assistant', text: said, timestamp: this.options.clock.now() / 1000, row_id: first + 1 })
      chat.turning = false
      this.say(chat, 'message.complete', {
        text: null, outcome: 'completed', status: 'complete', persisted_turn: { row_ids: [first, first + 1], complete: true, submission_id: inputId }
      }, turn)
    }
    const turnMs = this.fixture.header.turnMs?.[routed] ?? 0
    this.afterReply.push(() => {
      this.say(chat, 'session.info', { pending: [{ ...admission, input_id: inputId, text }], running: false, execution_generation: generation - 1, revision: chat.revision })
      this.say(chat, 'message.start', {}, turn)
      chat.rows.push({ role: 'user', text, timestamp, row_id: first })
      chat.turning = true
      if (turnMs > 0) this.options.clock.setTimeout(reply, turnMs)
      else reply()
    })
    return admission
  }

  /**
   * A message handed to `routed` runs as a turn of its Bot Chat, made if it has none. Hermes stores the message as a
   * user row of kind `internal_notification` (gateway/response_filters.py:203, gateway/run_turn_prepare.py:791). Its
   * admission is listed queued, then claimed, with input id `bot:<delivery id>` (gateway/session_authority.py:680,
   * :1229-1241, gateway/session_bot.py:980), and its `message.start` carries no text (gateway/session_automation.py:394-408).
   * `sessions.changed` follows the row count at the turn's start and end (tui_gateway/change_watcher.py:461-478).
   */
  /**
   * The receipt of delivery `id`. Its first `deliver` admits it and answers `claimed`, and the same id asked again answers
   * the receipt as it is now, `settled` with the reply once the turn ended (`_receipt_answer`, gateway/session_bot.py:836-848).
   * Another message, or another profile, under that id is refused as `admission_conflict` (`_require_same_delivery`).
   */
  deliver(routed: string, id: string, message: string, reply: string, ms: number): Obj {
    const held = this.deliveries.get(id)
    if (held !== undefined) {
      if (held.message !== message || held.profile_home !== `/fixture/profiles/${routed}`) throw new Refused('admission_conflict')
      return held
    }
    const chat = this.handIn(routed, id, message, reply, ms)
    const receipt = {
      delivery_id: id, profile_home: `/fixture/profiles/${routed}`, session_id: chat.id, message, admission_id: `${chat.id}-admission-${id.slice(0, 8)}`
    }
    this.deliveries.set(id, { status: 'claimed', ...receipt })
    this.options.clock.setTimeout(() => this.deliveries.set(id, { status: 'settled', ...receipt, reply }), ms)
    return { status: 'claimed', ...receipt }
  }

  handIn(routed: string, id: string, message: string, reply: string, ms: number): EchoChat {
    const chat = this.botChats.get(routed) ?? this.newBotChat(routed)
    const generation = ++chat.generation
    const turn = { authority_epoch: 1, execution_generation: generation, admission_id: `${chat.id}-admission-${generation}` }
    const claimed = {
      ...turn, ref: { profile_id: routed, session_id: chat.id }, sequence: generation, status: 'started', outcome: null, input_id: `bot:${id}`, text: message
    }
    const first = chat.nextRowId
    const changed = () => {
      for (const socket of this.sockets) socket.peer.write({ jsonrpc: '2.0', method: 'event', params: { type: 'sessions.changed' } })
    }
    chat.rows.push({ role: 'user', text: message, display_kind: 'internal_notification', timestamp: this.options.clock.now() / 1000, row_id: first })
    chat.turning = true
    this.say(chat, 'session.info', { pending: [{ ...claimed, status: 'queued' }], running: false, execution_generation: generation - 1, revision: chat.revision })
    this.say(chat, 'message.start', {}, turn)
    this.say(chat, 'session.info', { pending: [claimed], running: true, execution_generation: generation, revision: chat.revision })
    changed()
    this.options.clock.setTimeout(() => {
      this.say(chat, 'message.delta', { text: reply, segment: 0, offset: 0 }, turn)
      chat.rows.push({ role: 'assistant', text: reply, timestamp: this.options.clock.now() / 1000, row_id: first + 1 })
      if (chat.generation === generation) chat.turning = false
      this.say(chat, 'message.complete', {
        text: null, outcome: 'completed', status: 'complete', persisted_turn: { row_ids: [first, first + 1], user_row_id: first, complete: true }
      }, turn)
      changed()
    }, ms)
    return chat
  }

  private say(chat: EchoChat, type: string, payload: Obj, stamp: Obj = {}): void {
    const params = { ...stamp, type, session_id: chat.id, payload, replay_epoch: chat.epoch, seq: (chat.ring.at(-1)?.seq ?? 0) + 1 }
    chat.ring.push(params)
    for (const socket of this.viewers(chat.id)) socket.peer.write({ jsonrpc: '2.0', method: 'event', params })
  }

  /** A session control's read or write (gateway/session_busy_controls.py:30-108): `{key, value, scope}`. */
  control(params: Obj, routed: string, write: boolean): unknown {
    const held = this.controls
    if (held === null) throw unknownMethod(write ? 'config.set' : 'config.get')
    const { key } = params
    const allowed = ['session_id', 'profile', 'key', ...(write ? ['value'] : [])]
    if (!isText(key) || !(key in held) || Object.keys(params).some(name => !allowed.includes(name))) throw new Refused('invalid_params')
    this.authorize(params, routed)
    if (write) {
      const word = key === 'busy' ? BUSY_MODES.find(mode => mode === params.value) : SWITCH_WORDS[String(params.value).trim().toLowerCase()]
      if (!isText(word)) throw new Refused('invalid_params')
      held[key] = word
    }
    return { key, value: held[key], scope: 'session' }
  }

  modelMenu(current: Model | null): unknown {
    const { models } = this.fixture.header
    if (!isObject(models)) throw unknownMethod('model.options')
    return current === null ? models : { ...models, model: current.model, ...(current.provider === null ? {} : { provider: current.provider }) }
  }

  /**
   * `profiles.list` (tui_gateway/methods_profiles.py:271-290): the header's rows, each naming the
   * Bot Chat its profile has now. A socket bound to one profile gets the other rows with no session
   * fields (gateway/session_group_controls.py:366-384).
   */
  roster(socket: Socket): unknown {
    const { profiles } = this.fixture.header
    if (!isObject(profiles)) throw unknownMethod('profiles.list')
    return {
      ...profiles,
      profiles: this.profiles.map(row => {
        if (!isText(row.name)) return row
        if (socket.reach === 'profile' && row.name !== this.home) return Object.fromEntries(Object.entries(row).filter(([key]) => !SESSION_FIELDS.has(key)))
        return { ...row, canonical_session: this.canonical(row.name, row.canonical_session) }
      })
    }
  }

  /**
   * `projects.tree` (tui_gateway/methods_config.py:137-150). It is no canonical method (gateway/session_controls.py:239-247
   * lists the handlers), so like `profiles.create` only a socket with the interactive grant reaches it. A project previews
   * its three newest chats unless `preview_limit` asks for more (tui_gateway/project_tree.py:439-442). Home holds the chats
   * no project's folder holds, and leads the list (:496-499). Without seeded projects it is always listed, so a chat's versions read there.
   */
  tree(socket: Socket, params: Obj, routed: string): unknown {
    const nodes = this.projectNodes(socket, 'projects.tree', routed)
    const previews = isInt(params.preview_limit) && params.preview_limit !== 0 ? Math.max(0, params.preview_limit) : 3
    return {
      projects: nodes.map(({ rows, ...node }) => ({ ...node, repos: [], previewSessions: rows.slice(0, previews) })),
      active_id: null, scoped_session_ids: nodes.flatMap(node => node.sessionIds)
    }
  }

  /** `projects.project_sessions` (tui_gateway/methods_config.py:152-165): one project with its chats in a lane per folder, or null for an id that names none. */
  projectSessions(socket: Socket, params: Obj, routed: string): unknown {
    const node = this.projectNodes(socket, 'projects.project_sessions', routed).find(held => held.id === params.project_id)
    if (!isText(params.project_id)) throw new Refused('invalid_params', { code: 5063, message: 'project_id required' })
    if (node === undefined) return { project: null }
    const lanes = new Map<string | null, Obj[]>()
    for (const row of node.rows) lanes.set(node.isNoProject ? null : row.cwd as string, [...(lanes.get(node.isNoProject ? null : row.cwd as string) ?? []), row])
    return {
      project: {
        ...node, rows: undefined, previewSessions: [],
        repos: [...lanes].map(([path, sessions]) => ({
          id: path ?? '__no_project__', label: path ?? 'Home', path, sessionCount: sessions.length,
          groups: [{ id: path ?? '__no_project__', label: path ?? 'Home', path, isMain: path !== null, isKanban: false, isGit: false, sessions }]
        }))
      }
    }
  }

  /** `projects.create` (tui_gateway/methods_projects.py:91-101): a blank name or a folder another project has is 5063. */
  createProject(socket: Socket, params: Obj, routed: string): unknown {
    const held = this.projectsOf(socket, 'projects.create', routed)
    const name = typeof params.name === 'string' ? params.name.trim() : ''
    const folder = isText(params.primary_path) ? params.primary_path : Array.isArray(params.folders) && isText(params.folders[0]) ? params.folders[0] : ''
    if (name === '') throw new Refused('invalid_params', { code: 5063, message: 'project name must not be empty' })
    const owner = held.find(project => project.folder === folder)
    if (owner !== undefined) throw new Refused('invalid_params', { code: 5063, message: `folder already belongs to project '${owner.id}' (${owner.id}); switch to it instead of creating a duplicate` })
    const made: ProjectSeed = { id: `project-${++this.projectsMade}`, name, folder }
    this.projects.set(routed, [...held, made])
    return { project: { id: made.id, slug: made.id, name, primary_path: folder || null, archived: false, created_at: 0, folders: folder === '' ? [] : [{ path: folder, is_primary: true }] }, branch: '' }
  }

  /** `projects.update` (tui_gateway/methods_projects.py:58-73): an id that names no stored project is 5062. */
  updateProject(socket: Socket, params: Obj, routed: string): unknown {
    const held = this.projectsOf(socket, 'projects.update', routed)
    const project = held.find(each => each.id === params.id && each.found !== true)
    if (project === undefined) throw new Refused('not_found', { code: 5062, message: 'no such project' })
    const name = typeof params.name === 'string' ? params.name : project.name
    this.projects.set(routed, held.map(each => (each === project ? { ...each, name } : each)))
    return { project: { id: project.id, slug: project.id, name, primary_path: project.folder, archived: false, created_at: 0, folders: [] } }
  }

  /** `projects.delete` (tui_gateway/methods_projects.py:111-114): the chats stay, and fall to Home or another project. */
  deleteProject(socket: Socket, params: Obj, routed: string): unknown {
    const held = this.projectsOf(socket, 'projects.delete', routed)
    if (!held.some(each => each.id === params.id && each.found !== true)) throw new Refused('not_found', { code: 5062, message: 'no such project' })
    this.projects.set(routed, held.filter(each => each.id !== params.id))
    return { projects: [], active_id: null }
  }

  private projectsOf(socket: Socket, method: string, routed: string): ProjectSeed[] {
    if (this.fixture.header.tree !== true || socket.reach === 'profile') throw unknownMethod(method)
    if (!this.projects.has(routed)) this.projects.set(routed, [...(this.fixture.header.projects?.[routed] ?? [])])
    return this.projects.get(routed)!
  }

  /** Each chat goes to the project whose folder holds its folder, the longest winning (tui_gateway/project_tree.py:336-345), else to Home. */
  private projectNodes(socket: Socket, method: string, routed: string) {
    const projects = this.projectsOf(socket, method, routed)
    const chats = this.echoChats().filter(chat => chat.profile === routed && !chat.hidden && !chat.archived)
    const rows = chats.map(chat => chat.treeRow(chats.some(other => other.id === chat.parent) ? chat.parent : null))
      .sort((a, b) => Number(b.last_active) - Number(a.last_active))
    const holds = (folder: string, cwd: unknown) => typeof cwd === 'string' && (cwd === folder || cwd.startsWith(`${folder.replace(/\/+$/, '')}/`))
    const ownerOf = (row: Obj) => projects.filter(project => holds(project.folder, row.cwd)).sort((a, b) => b.folder.length - a.folder.length)[0]
    const node = (id: string, label: string, path: string | null, held: Obj[], flags: Obj) => ({
      id, label, path, color: null, icon: null, isAuto: false, isNoProject: false, ...flags,
      sessionCount: held.length, lastActive: Number(held[0]?.last_active ?? 0), sessionIds: held.map(row => String(row.id)), rows: held
    })
    const home = rows.filter(row => ownerOf(row) === undefined)
    return [
      ...(home.length > 0 || projects.length === 0 ? [node('__no_project__', 'Home', null, home, { isNoProject: true })] : []),
      ...projects.map(project => node(project.id, project.name, project.folder, rows.filter(row => ownerOf(row) === project), { isAuto: project.found === true }))
    ]
  }

  /**
   * `profiles.create` (tui_gateway/methods_profiles.py:296-347). It is no canonical method: only a socket whose grant covers
   * the interactive purpose reaches the legacy handler (tui_gateway/ws.py:403-411, tui_gateway/ws_legacy_fallback.py:53-62),
   * so a bound socket gets -32601. The new profile joins the roster, and calls routed to it work like any listed bot's.
   */
  create(socket: Socket, params: Obj): unknown {
    const { profiles, createWarnings = [] } = this.fixture.header
    if (!isObject(profiles) || socket.reach === 'profile') throw unknownMethod('profiles.create')
    const asked = (key: string) => (typeof params[key] === 'string' ? params[key].trim() : '')
    if (asked('name') === '') throw refusedCreate(4061, 'name required', 'ValueError', 'profile name cannot be empty')
    const canon = asked('name').toLowerCase()
    const refusal = nameRefusal(canon, name => this.profiles.some(row => row.name === name))
    if (refusal !== null) throw refusal
    const [model, provider] = [asked('model'), asked('provider')]
    const pinned = model !== '' && provider !== ''
    const soulWritten = typeof params.soul === 'string' && params.soul.trim() !== ''
    const home = this.profiles.find(row => row.name === this.home)?.path
    const path = `${isText(home) ? home : '/hermes-home'}/profiles/${canon}`
    if (typeof params.soul === 'string') this.souls.set(canon, params.soul)
    this.profiles.push({
      name: canon, path, is_default: false, model: pinned ? model : null, provider: pinned ? provider : null, description: asked('description'),
      display_name: '', skill_count: 0, previous_names: []
    })
    return {
      ok: true, name: asked('name'), path, soul_written: soulWritten, model_set: pinned,
      mirrored: { env: true, auth: 'shared', model_inherited: !pinned, voice: false }, warnings: createWarnings
    }
  }

  /** `_resolve_profile` (tui_gateway/methods_profiles.py:67-79) for an editor call, which reaches only the legacy handler, as `profiles.create` does. */
  private profileAt(socket: Socket, method: string, params: Obj): number {
    this.reachesEditor(socket, method)
    const name = typeof params.name === 'string' ? params.name.trim() : ''
    if (name === '') throw refusedProfile(4063, 'name required')
    const at = this.profiles.findIndex(row => row.name === name)
    if (at < 0) throw refusedProfile(4064, `profile '${name}' not found`)
    return at
  }

  private reachesEditor(socket: Socket, method: string): void {
    if (!isObject(this.fixture.header.profiles) || socket.reach === 'profile') throw unknownMethod(method)
  }

  private patchRow(at: number, changes: Obj): void {
    this.profiles[at] = { ...this.profiles[at], ...changes }
  }

  describeProfile(socket: Socket, params: Obj): unknown {
    const row = this.profiles[this.profileAt(socket, 'profiles.describe', params)] as Obj
    const name = row.name as string
    const described = {
      name, description: typeof row.description === 'string' ? row.description : '', soul: this.souls.get(name) ?? '',
      model: { provider: isText(row.provider) ? row.provider : '', default: isText(row.model) ? row.model : '' },
      skills: (this.skills.get(name) ?? []).map(({ name: skill, enabled }) => ({ name: skill, enabled })), toolsets: [], toolsets_pinned: false, mcp_servers: []
    }
    this.playSkillsElsewhere(name)
    return described
  }

  /** The catalog lists a profile's enabled skills only (agent/skill_commands.py:381-392), each a pair and a `skills` key. */
  withSkills(catalog: Obj, profile: string | null): Obj {
    const enabled = (this.skills.get(profile ?? this.home) ?? []).filter(skill => skill.enabled)
    if (enabled.length === 0) return catalog
    const pairs = Array.isArray(catalog.pairs) ? catalog.pairs : []
    const skills = isObject(catalog.skills) ? catalog.skills : {}
    return {
      ...catalog,
      pairs: [...pairs, ...enabled.map(skill => [`/${skill.name}`, skill.description])],
      skills: { ...skills, ...Object.fromEntries(enabled.map(skill => [`/${skill.name}`, {}])) }
    }
  }

  readsSkill(params: Obj): boolean {
    return this.fixture.header.skills !== undefined && !(typeof params.id === 'string' && params.id.startsWith('memory:'))
  }

  /** Hermes refuses a key the contract lacks before the handler runs (tui_gateway/rpc_dispatch.py:24-28), and `learning.detail` takes only `id`. */
  skillDetail(params: Obj): unknown {
    if (this.fixture.header.skills === undefined) throw unknownMethod('learning.detail')
    if (Object.keys(params).some(key => key !== 'id')) throw new Refused('invalid_params', { code: 4000, message: 'invalid params for learning.detail: extra inputs are not permitted' })
    const id = typeof params.id === 'string' ? params.id : ''
    const { describe } = this.fixture.header
    const trimmed = (path: unknown) => (typeof path === 'string' ? path.replace(/\/+$/, '') : path)
    const launch = this.profiles.find(row => isObject(describe) && trimmed(row.path) === trimmed(describe.profile_id))?.name
    const skill = (this.skills.get(isText(launch) ? launch : this.home) ?? []).find(listed => listed.name === id)
    return skill === undefined ? { ok: false, message: `skill '${id}' not found` } : { ok: true, kind: 'skill', id, label: id, content: skill.body }
  }

  /** Hermes broadcasts `skills.changed` when a skill root or the disabled set moves (tui_gateway/change_watcher.py:444-468). */
  private skillsChanged(): void {
    for (const socket of this.sockets) socket.peer.write({ jsonrpc: '2.0', method: 'event', params: { type: 'skills.changed', payload: {} } })
  }

  private playSkillsElsewhere(profile: string): void {
    const elsewhere = this.skillsElsewhere
    if (elsewhere === undefined || elsewhere.profile !== profile) return
    this.skillsElsewhere = undefined
    this.options.clock.setTimeout(() => {
      const skill = this.skills.get(profile)?.find(listed => listed.name === elsewhere.name)
      if (skill === undefined) return
      skill.enabled = elsewhere.enabled
      this.skillsChanged()
    }, elsewhere.afterMs)
  }

  /** Each section is applied on its own, and `applied` reports each one sent (tui_gateway/methods_profiles.py:387-410). */
  configure(socket: Socket, params: Obj): unknown {
    const at = this.profileAt(socket, 'profiles.configure', params)
    const applied: Record<string, unknown> = {}
    if (isObject(params.ui_meta)) Object.assign(applied, this.writeUiMeta(at, params.ui_meta, params.ui_meta_expected_revisions))
    if (typeof params.soul === 'string') {
      this.souls.set(this.profiles[at]?.name as string, params.soul)
      applied.soul = true
    }
    if (typeof params.description === 'string') {
      this.patchRow(at, { description: params.description.trim() })
      applied.description = true
    }
    // `_configure_model` (tui_gateway/methods_profiles.py:582-604): a guarded model writes nothing until the call comes back with `confirm_expensive_model`.
    const model = typeof params.model === 'string' ? params.model.trim() : ''
    const provider = typeof params.provider === 'string' ? params.provider.trim() : ''
    const pinning = model !== '' && provider !== ''
    const confirm = pinning && this.guards({ model, provider }) && !truthy(params.confirm_expensive_model) ? `${model} costs more per message.` : null
    if (pinning && confirm === null) {
      this.patchRow(at, { model, provider })
      applied.model = true
    }
    if (Array.isArray(params.enabled_toolsets)) applied.toolsets = params.enabled_toolsets.every(isText)
    if (Array.isArray(params.disabled_skills)) {
      const disabled = new Set(params.disabled_skills.filter(isText).map(name => name.toLowerCase()).filter(name => !ESSENTIAL_SKILLS.has(name)))
      const skills = this.skills.get(this.profiles[at]?.name as string) ?? []
      const moved = skills.filter(skill => skill.enabled === disabled.has(skill.name.toLowerCase()))
      for (const skill of moved) skill.enabled = !skill.enabled
      applied.skills = true
      if (moved.length > 0) this.skillsChanged()
    }
    return { ok: Object.values(applied).every(Boolean), applied, ...(confirm === null ? {} : { confirm_required: true, confirm_message: confirm }) }
  }

  /** The model a profile's config pins, which `model.options` with no session names (tui_gateway/methods_complete.py:297-334). */
  pinnedModel(profile: string): Model | null {
    const row = this.profiles.find(held => held.name === profile)
    return row !== undefined && isText(row.model) && isText(row.provider) ? { model: row.model, provider: row.provider } : null
  }

  /** `_configure_ui_meta` (tui_gateway/methods_profiles.py:496-548): a key-wise merge behind a per-key revision check that rejects the whole write. */
  private writeUiMeta(at: number, incoming: Obj, expected: unknown): Obj {
    if (this.clash !== undefined) {
      const row = this.profiles[at] as Obj
      const meta = isObject(row.ui_meta) ? row.ui_meta : {}
      const revisions = isObject(row.ui_meta_revisions) ? row.ui_meta_revisions : {}
      const bots = isObject(meta['hermes-bots']) ? meta['hermes-bots'] : {}
      this.patchRow(at, {
        ui_meta: { ...meta, 'hermes-bots': { ...bots, title: this.clash.title } },
        ui_meta_revisions: { ...revisions, 'hermes-bots': (isInt(revisions['hermes-bots']) ? revisions['hermes-bots'] : 0) + 1 }
      })
      this.clash.left--
      if (this.clash.left === 0) this.clash = undefined
    }
    if (expected !== undefined && expected !== null && !isObject(expected)) return { ui_meta: false }
    const row = this.profiles[at] as Obj
    const revisions: Record<string, number> = { ...(isObject(row.ui_meta_revisions) ? row.ui_meta_revisions as Record<string, number> : {}) }
    const conflicts = Object.fromEntries(Object.keys(isObject(expected) ? incoming : {}).flatMap(key => {
      const wanted = (expected as Obj)[key]
      const actual = revisions[key] ?? 0
      return isInt(wanted) && wanted >= 0 && wanted === actual ? [] : [[key, { expected: wanted ?? null, actual }]]
    }))
    if (Object.keys(conflicts).length > 0) {
      return { ui_meta: false, ui_meta_conflicts: conflicts, ui_meta_revisions: Object.fromEntries(Object.keys(incoming).map(key => [key, revisions[key] ?? 0])) }
    }
    const current: Record<string, unknown> = { ...(isObject(row.ui_meta) ? row.ui_meta : {}) }
    for (const [key, value] of Object.entries(incoming)) {
      if (value === null) delete current[key]
      else current[key] = value
      revisions[key] = (revisions[key] ?? 0) + 1
    }
    this.patchRow(at, { ui_meta: Object.keys(current).length > 0 ? current : null, ui_meta_revisions: revisions })
    return { ui_meta: true, ui_meta_revisions: Object.fromEntries(Object.keys(incoming).map(key => [key, revisions[key]])) }
  }

  /** The checks and codes of tui_gateway/methods_profiles.py:413-448, in its order. */
  setAsset(socket: Socket, params: Obj): unknown {
    this.reachesEditor(socket, 'profiles.set_asset')
    const asset = (typeof params.asset === 'string' && params.asset.trim() !== '' ? params.asset : 'avatar').trim().toLowerCase()
    if (typeof params.name !== 'string' || params.name.trim() === '') throw refusedProfile(4063, 'name required')
    if (asset !== 'avatar') throw refusedProfile(4066, `unknown asset '${asset}' (supported: avatar)`)
    const at = this.profileAt(socket, 'profiles.set_asset', params)
    const name = this.profiles[at]?.name as string
    if (truthy(params.clear)) {
      const removed = Number(this.pictures.delete(name))
      this.patchRow(at, { has_avatar: false })
      return { ok: true, asset, size: 0, removed }
    }
    const data = typeof params.data === 'string' ? params.data : ''
    if (data === '') throw refusedProfile(4067, 'data required (data URL or base64)')
    const encoded = /^data:(image\/(?:png|jpeg|webp));base64,([\s\S]*)$/.exec(data)?.[2] ?? data
    if (!BASE64.test(encoded)) throw refusedProfile(4068, 'data is not valid base64')
    const blob = Buffer.from(encoded, 'base64')
    if (blob.length > PICTURE_MAX_BYTES) throw refusedProfile(4069, `asset too large (${blob.length} bytes; max 2MB)`)
    const mime = pictureTypeOf(blob)
    if (mime === null) throw refusedProfile(4070, 'unsupported image format (PNG/JPEG/WebP only)')
    const { assetFails } = this.fixture.header
    if (assetFails !== undefined) throw refusedProfile(5065, assetFails)
    this.pictures.set(name, { mime, size: blob.length, data: `data:${mime};base64,${blob.toString('base64')}` })
    this.patchRow(at, { has_avatar: true })
    return { ok: true, asset, size: blob.length }
  }

  /**
   * `voice.toggle` status: voice mode off, and speech-to-text as the header says. It is no canonical method, so like `image.generate`
   * only a socket with the interactive grant reaches it. No `speechToText`: a Hermes without the call.
   */
  voiceStatus(socket: Socket): unknown {
    const { speechToText } = this.fixture.header
    if (speechToText === undefined || socket.reach === 'profile') throw unknownMethod('voice.toggle')
    return { enabled: false, record_key: 'ctrl+b', tts: false, stt_available: speechToText }
  }

  /**
   * `image.generate` (tui_gateway/methods_images.py:57-96). It is no canonical method, so like `profiles.create` only a socket with
   * the interactive grant reaches it. `image_data` is left out when the picture is over `max_bytes`, as Hermes leaves out a download over it.
   */
  generate(socket: Socket, params: Obj): unknown {
    const { images } = this.fixture.header
    if (images === undefined || socket.reach === 'profile') throw unknownMethod('image.generate')
    if (truthy(params.probe)) return { available: images.available }
    if (!images.available) return { available: false, success: false, error: 'No image generation backend configured (run `hermes tools` to enable one).' }
    if ((typeof params.prompt === 'string' ? params.prompt : '').trim() === '') throw refusedProfile(4071, 'prompt required')
    if (images.error !== undefined) return after(images.delay_ms, { available: true, success: false, error: images.error })
    const cap = Math.min(isInt(params.max_bytes) && params.max_bytes > 0 ? params.max_bytes : 8_000_000, 16_000_000)
    const fits = images.picture !== undefined && Buffer.from(images.picture.slice(images.picture.indexOf(',') + 1), 'base64').byteLength <= cap
    return after(images.delay_ms, { available: true, success: true, image: '/hermes-home/cache/images/generated.png', ...(fits ? { image_data: images.picture } : {}) })
  }

  private leaseOf(profile: string) {
    const held = this.leases.get(profile) ?? { holder: 'agent', viewer: null, epoch: 0 }
    const viewer_hash = held.viewer === null ? null : createHash('sha256').update(held.viewer).digest('hex').slice(0, 12)
    return { held, wire: { holder: held.holder, viewer_id: null, viewer_hash, since: 0, epoch: held.epoch } }
  }

  private screenOf(profile: string) {
    const said = this.fixture.header.display?.[profile]
    return this.screens.get(profile) ?? { running: said?.running ?? false, missing: said?.missing ?? [] }
  }

  private toEveryClient(type: string, payload: Obj): void {
    for (const each of this.sockets) each.peer.write({ jsonrpc: '2.0', method: 'event', params: { type, payload } })
  }

  /**
   * `display.status` (tui_gateway/methods_display.py:50-57), with the fields `tools/bot_desktop/runtime.py` `status` fills for a screen on
   * the gateway's own machine. `profile_key` stands in for the profile's home.
   */
  screenStatus(profile: string): Obj {
    const { running, missing } = this.screenOf(profile)
    const blocker = running || missing.length > 0 ? null : this.fixture.header.display?.[profile]?.blocker ?? null
    return {
      profile, supported: true, installed: missing.length === 0, missing, running, display: running ? ':21' : null, geometry: '1440x900',
      install_command: missing.length > 0 ? SCREEN_INSTALL : null, blocker, placement: 'gateway', lease: this.leaseOf(profile).wire, profile_key: `/hermes-home/profiles/${profile}`
    }
  }

  /** `display.thumbnail` (tui_gateway/methods_display.py:60-78): no frame while the screen is off or a person has control. */
  screenFrame(profile: string): Obj {
    if (this.leaseOf(profile).held.holder === 'human') return { data_url: null, suppressed: 'human_has_control' }
    return { data_url: this.screenOf(profile).running ? this.fixture.header.display?.[profile]?.thumbnail ?? null : null }
  }

  /**
   * `display.start` (tui_gateway/methods_display.py:81-90), refused in the words of `tools/bot_desktop/runtime.py` `start`. The start reaches
   * every client as `display.status`, as Hermes's watch of the screen's files sends it (tui_gateway/methods_display_watch.py:82-102).
   */
  screenStart(profile: string): Obj {
    const { running, missing } = this.screenOf(profile)
    const refuse = (message: string) => new Refused(message, { code: 5300, message })
    if (missing.length > 0) throw refuse(`Bot Desktop needs ${missing.join(', ')} on the gateway host. Install: ${SCREEN_INSTALL}`)
    const blocker = this.fixture.header.display?.[profile]?.blocker
    if (!running && blocker !== undefined) throw refuse(blocker)
    this.screens.set(profile, { running: true, missing })
    if (!running) this.afterReply.push(() => this.toEveryClient('display.status', this.screenStatus(profile)))
    return this.screenStatus(profile)
  }

  /**
   * `display.install` (tui_gateway/methods_display.py:190-236). The install runs after the reply. When sudo needs a password it first asks the
   * socket that started it, with a request that names no session, and goes on when `answered` hears the reply.
   */
  screenInstall(socket: Socket, profile: string): Obj {
    if (this.installing.has(profile)) throw new Refused('busy', { code: 5300, message: 'an install is already running for this profile' })
    this.installing.add(profile)
    const profile_key = `/hermes-home/profiles/${profile}`
    this.afterReply.push(() => {
      if (this.fixture.header.display?.[profile]?.install?.sudo !== true) return this.install(profile, true)
      const id = `srq-display-${++this.sudoAsked}`
      // Hermes gives up on the request after 300 s, as on no password (tui_gateway/methods_display.py:211).
      const expire = this.options.clock.setTimeout(() => {
        if (this.sudoAsks.delete(id)) this.install(profile, false)
      }, SUDO_WAIT_MS)
      this.sudoAsks.set(id, { profile, socket, expire })
      socket.peer.write({ jsonrpc: '2.0', id, method: 'display.install.sudo', params: { session_id: '', profile_key } })
    })
    return { started: true, command: SCREEN_INSTALL, profile_key }
  }

  /** The install itself, as `tools/bot_desktop/install.py` `_run` streams it: the command, the package manager's lines, then how it ended. */
  private install(profile: string, privileged: boolean): void {
    const said = this.fixture.header.display?.[profile]?.install
    const profile_key = `/hermes-home/profiles/${profile}`
    const code = privileged ? said?.code ?? 0 : -1
    const lines = privileged ? [`$ ${SCREEN_INSTALL}`, ...(said?.lines ?? [])] : ['install cancelled: no sudo password provided']
    const frames = [
      ...lines.map(line => () => this.toEveryClient('display.install.log', { profile_key, line })),
      () => {
        this.installing.delete(profile)
        if (code === 0) this.screens.set(profile, { ...this.screenOf(profile), missing: [] })
        this.toEveryClient('display.install.done', { profile_key, code, status: this.screenStatus(profile) })
      }
    ]
    const ms = said?.ms ?? 0
    const next = () => {
      const frame = frames.shift()
      if (frame === undefined) return
      frame()
      if (ms > 0) this.options.clock.setTimeout(next, ms)
      else next()
    }
    if (ms > 0) this.options.clock.setTimeout(next, ms)
    else next()
  }

  /** The reply to a `display.install.sudo` request: an empty value, or an error, is no password (tools/bot_desktop/install.py:122-125). */
  private sudoAnswered(socket: Socket, id: string, frame: Obj): boolean {
    const ask = this.sudoAsks.get(id)
    if (ask === undefined || ask.socket !== socket) return false
    this.sudoAsks.delete(id)
    ask.expire()
    this.install(ask.profile, isObject(frame.result) && isText(frame.result.value) && frame.result.value !== '')
    return true
  }

  /**
   * `display.observe` (tui_gateway/methods_display.py:122-171). An id this socket was minted is kept, and any other ask mints a new
   * one. The ticket opens nothing here: a fixture has no screen to stream.
   */
  observe(socket: Socket, params: Obj, profile: string): Obj {
    if (!this.screenOf(profile).running) throw new Refused('not running', { code: 5300, message: "this profile's Bot Desktop is not running; call display.start first" })
    const mine = this.viewerIds.get(socket) ?? new Set<string>()
    this.viewerIds.set(socket, mine)
    const asked = typeof params.viewer_id === 'string' ? params.viewer_id : ''
    const viewer_id = mine.has(asked) ? asked : `viewer-${++this.minted}`
    mine.add(viewer_id)
    return { ...this.screenStatus(profile), ticket: 'fixture-display-ticket', path: '/api/display/ws', viewer_id }
  }

  /**
   * `display.lease.acquire` and `release` (tui_gateway/methods_display.py:239-268). Only a viewer id this socket was minted may take or
   * hand back control, or one from another socket handing back with `force`, and each change reaches every client as `display.lease`.
   */
  lease(socket: Socket, params: Obj, profile: string, holder: 'agent' | 'human'): Obj {
    const viewer = typeof params.viewer_id === 'string' ? params.viewer_id : null
    const forced = holder === 'agent' && params.force === true
    if (viewer === null || (!forced && this.viewerIds.get(socket)?.has(viewer) !== true)) {
      throw new Refused('viewer_mismatch', { code: 5300, message: 'viewer_id was not minted for this connection; call display.observe first', data: { code: 'viewer_mismatch' } })
    }
    const { held } = this.leaseOf(profile)
    const moves = holder === 'human' ? held.holder !== 'human' || held.viewer !== viewer : held.holder === 'human' && held.viewer === viewer
    if (moves) {
      this.leases.set(profile, { holder, viewer: holder === 'human' ? viewer : null, epoch: held.epoch + 1 })
      const payload = { profile_key: `/hermes-home/profiles/${profile}`, lease: this.leaseOf(profile).wire }
      this.afterReply.push(() => this.toEveryClient('display.lease', payload))
    }
    return { lease: this.leaseOf(profile).wire }
  }

  /** `llm.oneshot` (tui_gateway/methods_session.py:1249-1276), which a socket with no interactive grant does not reach. */
  oneshot(socket: Socket): unknown {
    const { oneshot } = this.fixture.header
    if (oneshot === undefined || socket.reach === 'profile') throw unknownMethod('llm.oneshot')
    if (oneshot.error !== undefined) throw refusedProfile(5030, `one-shot generation failed: ${oneshot.error}`)
    return after(oneshot.delay_ms, { text: oneshot.text ?? '' })
  }

  /**
   * `learning.*` (tui_gateway/methods_tools.py) is no canonical method, so like `image.generate` only a socket with the
   * interactive grant reaches it. The handler ignores `profile` and writes the launch home. Hermes rejects the key
   * before the handler, which the param check of a sidecar-only method does not reproduce, so the client must omit it.
   */
  learning(method: string, socket: Socket): MemoryBook {
    if (this.memory === null || socket.reach === 'profile') throw unknownMethod(method)
    return this.memory
  }

  /** `vault.*` reaches only the legacy handlers, as `profiles.create` does, each in the profile the call names. */
  vaultCall(socket: Socket, method: string, params: Obj, routed: string): unknown {
    if (this.vault === null || socket.reach === 'profile') throw unknownMethod(method)
    return this.vault.call(method, params, routed)
  }

  /** `cli.exec` runs `hermes <argv>` in a child process and answers its exit code and output, so a failed command is no refusal. */
  cliExec(socket: Socket, params: Obj): unknown {
    if (this.backups === null || socket.reach === 'profile') throw unknownMethod('cli.exec')
    const { argv } = params
    if (!Array.isArray(argv) || !argv.every(word => typeof word === 'string')) throw new Refused('argv must be list[str]', { code: 4003, message: 'argv must be list[str]' })
    const ran = (code: number, output: string) => ({ blocked: false, code, output })
    const [flag, profile, verb, action, ...words] = argv as string[]
    const force = action === 'set' && words.includes('--force')
    const [word, ...rest] = words.filter(each => !(force && each === '--force'))
    const key = BACKUP_KEYS.find(known => known === word)
    if (flag !== '-p' || profile === undefined || verb !== 'config' || key === undefined) {
      return ran(1, `This test Hermes runs only "hermes -p <profile> config get|set|unset" of ${BACKUP_KEYS.join(' and ')}, not "hermes ${argv.join(' ')}".`)
    }
    if (!this.profiles.some(row => row.name === profile)) return ran(1, `Profile '${profile}' does not exist.`)
    const config = this.backups.get(profile) ?? { fallback_providers: [] }
    this.backups.set(profile, config)
    if (action === 'get' && rest.join(' ') === '--json') return key in config ? ran(0, JSON.stringify(config[key])) : ran(1, `Config key not set: ${key}`)
    if (action === 'unset' && rest.length === 0) {
      if (!(key in config)) return ran(1, `Config key not set: ${key}`)
      delete config[key]
      return ran(0, `✓ Unset ${key}`)
    }
    if (action === 'set' && rest.length === 1) {
      const held = config[key]
      if (!force && typeof held === 'object' && held !== null && !Array.isArray(held)) {
        return ran(1, `✗ Cannot set '${key}' to a scalar — '${key}' is a configuration section with ${Object.keys(held).length} sub-key(s).`)
      }
      try {
        config[key] = JSON.parse(rest[0] as string)
      } catch {
        return ran(1, `✗ Value for '${key}' looks like a list/mapping but is not valid YAML/JSON — nothing was written.`)
      }
      return ran(0, `✓ Set ${key} = ${rest[0]}`)
    }
    return ran(1, `This test Hermes can't run "hermes ${argv.join(' ')}".`)
  }

  /** `mcp.servers.*` reach only the legacy handlers, as `profiles.create` does, each in the profile the call names. */
  toolServers(socket: Socket, method: string, params: Obj, routed: string): unknown {
    if (this.mcp === null || socket.reach === 'profile') throw unknownMethod(method)
    return this.mcp.call(method, params, routed)
  }

  /** tui_gateway/methods_tools.py:1737-1762, 1772-1786; hermes_cli/plugins_cmd_install.py:504, :844 */
  plugins(socket: Socket, params: Obj, routed: string): unknown {
    const shared = this.pluginRows
    if (shared === null || socket.reach === 'profile') throw unknownMethod('plugins.manage')
    const action = params.action ?? 'list'
    const installed = this.installedByProfile.get(routed) ?? []
    const rows = [...shared, ...installed]
    if (action === 'toggle') return this.togglePlugin(rows, params)
    if (action === 'install') return this.installPlugin(rows, installed, params, routed)
    if (action !== 'list') throw new Refused('unplayed_action', { code: 4019, message: `the scripted gateway plays no plugins.manage ${String(action)}` })
    const listed = rows.map(pluginRow)
    const userCount = listed.filter(row => row.source !== 'bundled').length
    return { plugins: listed, user_count: userCount, bundled_count: listed.length - userCount }
  }

  /** `_plugins_toggle` (tui_gateway/methods_tools.py:1743-1762) and `dashboard_set_agent_plugin_enabled` (hermes_cli/plugins_cmd.py:1032-1066). */
  private togglePlugin(rows: PluginState[], params: Obj): unknown {
    if (this.fixture.header.listOnly === true) throw new Refused('unknown_action', { code: 4017, message: 'unknown plugins action: toggle' })
    const ident = (isString(params.key) ? params.key.trim() : '') || (isString(params.name) ? params.name.trim() : '')
    if (ident === '') throw new Refused('invalid_params', { code: 4019, message: "plugins.toggle requires a 'key' or 'name'" })
    const row = rows.find(plugin => plugin.key === ident) ?? rows.find(plugin => plugin.name === ident)
    if (row === undefined) throw new Refused('not_installed', { code: 5026, message: `Plugin '${ident}' is not installed or bundled.` })
    const status = params.enable === true ? 'enabled' : 'disabled'
    const changed = row.status !== status
    row.status = status
    return { ok: true, unchanged: !changed, restart_required: changed && (status === 'disabled' || row.restart_required === true), gateway_reloaded: false, activation: null, name: row.key, plugin: pluginRow(row) }
  }

  private installPlugin(rows: readonly PluginState[], installed: readonly PluginState[], params: Obj, routed: string): unknown {
    const { pluginCatalog, pluginRefusals } = this.fixture.header
    const name = isString(params.catalog_name) ? params.catalog_name.trim() : ''
    const refuse = (message: string) => new Refused('install_failed', { code: 5026, message })
    if (name === '') throw new Refused('invalid_params', { code: 4019, message: "plugins.install requires 'identifier', 'repo', or 'catalog_name'" })
    const row = pluginCatalog?.find(entry => entry.name === name)
    if (row === undefined) throw refuse(`'${name}' is not in the Hermes plugin catalog.`)
    if (pluginRefusals !== undefined && Object.hasOwn(pluginRefusals, name)) throw refuse(pluginRefusals[name]!)
    if (rows.some(plugin => plugin.name === name)) throw refuse(`Plugin '${name}' already exists.`)
    const text = (raw: unknown) => (typeof raw === 'string' ? raw : '')
    this.installedByProfile.set(routed, [...installed, { name, key: name, version: text(row.version), description: text(row.description), source: 'user', status: 'enabled', catalog_name: name }])
    return { ok: true, plugin_name: name, enabled: true, restart_required: false, warnings: [], missing_env: [], gateway_reloaded: true }
  }

  /** `tools.list` reaches only the legacy handler. Every chat, and none, has the header's toolsets, as a profile with no toolsets of its own does. */
  toolsets(socket: Socket, params: Obj): unknown {
    const listed = this.fixture.header.tools
    if (listed === undefined || socket.reach === 'profile') throw unknownMethod('tools.list')
    if (params.session_id !== undefined && typeof params.session_id !== 'string') throw new Refused('invalid_params')
    return { toolsets: listed.map(({ tools, ...row }) => ({ ...row, tool_count: tools.length, tools: [...tools] })) }
  }

  /**
   * `cron.manage` (tui_gateway/methods_tools.py:1311-1325), which a socket with no interactive grant does not reach. A list names
   * the store of the profile the frame names, and leaves paused jobs out unless asked for them. The first list starts the header's
   * runs. `pause`, `resume` and `remove` find the job by id in the store, change it as the cron tool does
   * (tools/cronjob_tools.py:765-779, 1030-1034), and are followed by the watcher's `cron.changed`.
   */
  cron(socket: Socket, params: Obj, routed: string): unknown {
    const { cron } = this.fixture.header
    if (cron === undefined || this.jobs === null || socket.reach === 'profile') throw unknownMethod('cron.manage')
    const owner = cron.unscoped === true ? this.home : routed
    const store = this.cronStores.get(owner) ?? []
    this.cronStores.set(owner, store)
    const action = params.action ?? 'list'
    if (action === 'list') {
      this.startRuns(this.jobs)
      const rows = store.filter(row => params.include_disabled === true || !(row.state === 'paused' || row.enabled === false)).map(row => ({ ...row }))
      return { success: true, count: rows.length, jobs: rows, ...(cron.unscoped === true || !isText(params.profile) ? {} : { scoped: params.profile }) }
    }
    if (action === 'add') return this.addJob(store, params)
    if (action !== 'pause' && action !== 'resume' && action !== 'remove') throw new Refused('unknown cron action', { code: 4016, message: `unknown cron action: ${String(action)}` })
    const at = store.findIndex(row => row.job_id === params.name)
    const job = store[at]
    if (job === undefined) return { success: false, error: `Job with ID or name '${String(params.name)}' not found. Use cronjob(action='list') to inspect jobs.` }
    this.cronChanged()
    if (action === 'remove') {
      store.splice(at, 1)
      return { success: true, message: `Cron job '${String(job.name)}' removed.`, removed_job: { id: job.job_id, name: job.name, schedule: job.schedule } }
    }
    const paused = action === 'pause'
    Object.assign(job, { enabled: !paused, state: paused ? 'paused' : 'scheduled' })
    return { success: true, job: { ...job } }
  }

  /** A `create` of the cron tool (tools/cronjob_tools.py): a job needs a schedule and a prompt, and Hermes names no failure but in `error`. */
  private addJob(store: Obj[], params: Obj): unknown {
    const asked = (key: string) => (typeof params[key] === 'string' ? params[key].trim() : '')
    if (asked('schedule') === '') return { success: false, error: 'schedule is required for create' }
    if (asked('prompt') === '') return { success: false, error: 'create requires either prompt or at least one skill' }
    const job = {
      job_id: `job-${++this.jobsAdded}`, name: asked('name'), schedule: asked('schedule'), prompt_preview: asked('prompt').slice(0, 100),
      deliver: asked('deliver') === '' ? 'local' : asked('deliver'), enabled: true, state: 'scheduled', next_run_at: null
    }
    store.push(job)
    this.cronChanged()
    return { success: true, job_id: job.job_id, name: job.name, schedule: job.schedule, job: { ...job } }
  }

  /** `cron.changed` (tui_gateway/change_watcher.py:460) to every socket, after the reply that caused it, as the watcher's tick is. */
  private cronChanged(): void {
    this.options.clock.setTimeout(() => {
      for (const socket of this.sockets) socket.peer.write({ jsonrpc: '2.0', method: 'event', params: { type: 'cron.changed', payload: {} } })
    }, 0)
  }

  /** `pet.gallery` (tui_gateway/methods_session.py:1467-1495), which a socket with no interactive grant does not reach. */
  petGallery(socket: Socket): unknown {
    const { pets } = this.fixture.header
    if (pets === undefined || socket.reach === 'profile') throw unknownMethod('pet.gallery')
    return after(pets.delay_ms, { enabled: false, active: '', pets: pets.pets })
  }

  /**
   * `pet.thumb` (tui_gateway/methods_session.py:1557-1563). Hermes crops an installed pet's sheet, and fetches any other pet's
   * only from the `url` the call names and only from a petdex host (agent/pet/store.py:224-245), and keeps each thumb it made.
   * Every other ask, and a slug with no thumb, fails open to `{ ok: false }`.
   */
  petThumb(socket: Socket, params: Obj): unknown {
    const { pets } = this.fixture.header
    if (pets === undefined || socket.reach === 'profile') throw unknownMethod('pet.thumb')
    const slug = typeof params.slug === 'string' ? params.slug.trim() : ''
    if (slug === '') throw refusedProfile(4004, 'missing slug')
    if (pets.refused_once?.includes(slug) && !this.thumbsRefused.has(slug)) {
      this.thumbsRefused.add(slug)
      return after(pets.delay_ms, { ok: false, slug })
    }
    const installed = pets.pets.some(pet => isObject(pet) && pet.slug === slug && pet.installed === true)
    const fetched = typeof params.url === 'string' && petdexHost(params.url)
    const kept = `${typeof params.profile === 'string' ? params.profile : 'default'} ${slug}`
    const thumb = (installed || fetched || this.thumbsKept.has(kept)) && Object.hasOwn(pets.thumbs, slug) ? pets.thumbs[slug] : undefined
    if (thumb !== undefined) this.thumbsKept.add(kept)
    return after(pets.delay_ms, thumb === undefined ? { ok: false, slug } : { ok: true, slug, dataUri: thumb })
  }

  /**
   * `pet.generate` (tui_gateway/methods_session.py:1613-1663), served with the pets and drawn from `images`. With no image model
   * it fails as Hermes does when no backend can draw (agent/pet/generate/imagegen.py:126-130), and `error` fails in those words
   * after `delay_ms`. A draw of `count` drafts, each the same picture, writes the token-only `pet.generate.progress`, one per draft after `delay_ms`, then the reply.
   */
  petGenerate(socket: Socket, params: Obj): unknown {
    const { pets, images } = this.fixture.header
    if (pets === undefined || socket.reach === 'profile') throw unknownMethod('pet.generate')
    if (!(typeof params.prompt === 'string' && params.prompt.trim() !== '') && !isText(params.referenceImage)) throw refusedProfile(4004, 'missing prompt')
    if (images === undefined || !images.available) throw refusedProfile(5031, NO_PET_BACKEND)
    const ms = images.delay_ms ?? 0
    const failed = (words: string) => {
      if (ms === 0) throw refusedProfile(5031, words)
      return new Later(ms, refusedProfile(5031, words))
    }
    if (images.error !== undefined) return failed(images.error)
    if (images.picture === undefined) return failed('generation produced no usable drafts')
    const token = `pet${String(++this.petTokens).padStart(9, '0')}`
    const count = isInt(params.count) ? Math.max(1, Math.min(4, params.count)) : 4
    const drafts = Array.from({ length: count }, (_, index) => ({ index, dataUri: images.picture }))
    const progress = (payload: Obj) => {
      if (this.sockets.has(socket)) socket.peer.write({ jsonrpc: '2.0', method: 'event', params: { type: 'pet.generate.progress', session_id: '', payload } })
    }
    const drawn = () => {
      for (const draft of drafts) progress({ token, count, ...draft })
    }
    progress({ token, count })
    if (ms === 0) drawn()
    else this.options.clock.setTimeout(drawn, ms)
    return after(ms, { ok: true, token, drafts })
  }

  getAsset(socket: Socket, params: Obj): unknown {
    const picture = this.pictures.get(this.profiles[this.profileAt(socket, 'profiles.get_asset', params)]?.name as string)
    return picture === undefined ? { found: false } : { found: true, ...picture }
  }

  private canonical(profile: string, recorded: unknown): Obj | null {
    const id = this.botChatId(profile)
    if (id === undefined) return null
    const kept = isObject(recorded) ? recorded : { root_title: BOT_CHAT, title: BOT_CHAT, preview: '' }
    return { ...kept, id, resolved_id: id }
  }

  /** gateway/session_server_requests.py:125-135 */
  openRequestList(): unknown[] {
    return [...this.view.requests].flatMap(([id, { method, params }]) => (UNREPLAYED.has(method) ? [] : [{ id, method, params }]))
  }

  releaseHeld(): void {
    if (this.drop.at !== 'holding') return
    const { step } = this.drop
    this.drop = { at: 'spent' }
    this.publish(step)
  }

  /** Each of the header's runs rewrites its home job `after_ms` after the first `cron.manage` list. */
  private startRuns(jobs: Obj[]): void {
    if (this.jobsListed) return
    this.jobsListed = true
    for (const { after_ms: afterMs, job_id: jobId, ...ran } of this.fixture.header.cron?.runs ?? []) {
      this.options.clock.setTimeout(() => {
        const job = jobs.find(row => row.job_id === jobId)
        if (job !== undefined) Object.assign(job, { last_error: null, ...ran })
        for (const socket of this.sockets) socket.peer.write({ jsonrpc: '2.0', method: 'event', params: { type: 'cron.changed', payload: {} } })
      }, afterMs)
    }
  }

  private viewers(sessionId: string = this.sessionId): Socket[] {
    return [...this.sockets].filter(socket => socket.subscriptions.has(sessionId))
  }

  private pump(): void {
    const step = this.fixture.steps[this.step]
    if (this.scheduled || this.finished) return
    if (step === undefined) {
      this.finished = true
      return this.settle.resolve()
    }
    if ('await' in step || 'answer' in step || this.viewers().length === 0) return
    const before = this.fixture.steps[this.step - 1]?.at ?? 0
    this.scheduled = true
    this.options.clock.setTimeout(() => {
      this.scheduled = false
      if (this.fixture.steps[this.step] === step && this.viewers().length > 0) this.play(step)
      this.pump()
    }, this.options.timing === 'recorded' ? step.at - before : 0)
  }

  private play(step: Exclude<FixtureStep, { await: string } | { answer: string }>): void {
    this.step++
    if ('stored' in step) {
      this.stored = step.stored
    } else if ('reads' in step) {
      this.reads = { ...this.reads, ...step.reads }
    } else if ('drop' in step) {
      this.closeAll(step.drop)
    } else {
      this.publish(step)
      if (this.drop.at === 'armed' && this.delivered === this.drop.afterPush) this.vanish(this.drop.missed)
    }
  }

  private closeAll(code: number): void {
    for (const socket of this.sockets) socket.peer.close(code)
    this.sockets.clear()
  }

  private vanish(missed: number): void {
    this.closeAll(ABNORMAL_CLOSE)
    const lost: PushStep[] = []
    for (let next = this.fixture.steps[this.step]; next !== undefined && lost.length < missed; next = this.fixture.steps[this.step]) {
      if ('stored' in next) this.stored = next.stored
      else if ('reads' in next) this.reads = { ...this.reads, ...next.reads }
      else if ('push' in next) lost.push(next)
      else break
      this.step++
    }
    const held = lost.length > 1 ? lost.pop() : undefined
    this.drop = held === undefined ? { at: 'spent' } : { at: 'holding', step: held }
    lost.forEach(step => this.publish(step))
  }

  /**
   * A session event is stamped into the ring and fanned out to the sockets attached to the session
   * (gateway/session_events.py:76-112).
   */
  private publish(step: PushStep): void {
    const push = this.withUsage(this.restamp(step.push))
    if (!isObject(push)) return
    const { id, method, params } = push
    if (method !== 'event') {
      if (typeof id === 'string' && typeof method === 'string') this.view.requests.set(id, { method, params })
    } else if (isObject(params) && isInt(params.seq)) {
      this.ring.push({ ...params, seq: params.seq })
      this.track(params)
    }
    const to = method === 'event' && isObject(params) && params.session_id === undefined ? [...this.sockets] : this.viewers()
    for (const socket of to) socket.peer.write(push)
    if (to.length > 0) this.delivered++
    if (!this.view.running && this.view.deferred !== null) this.landDeferred(this.view.deferred)
  }

  /** A turn's end carries the session's usage view for a local viewer (gateway/session_settlement_recovery.py:84-88). */
  private withUsage(push: unknown): unknown {
    const { usage } = this.fixture.header
    if (usage === undefined || !isObject(push) || !isObject(push.params)) return push
    const { params } = push
    if (params.type !== 'message.complete' || !isInt(params.execution_generation) || !isObject(params.payload)) return push
    return { ...push, params: { ...params, payload: { ...params.payload, usage: usageView(usage.after) } } }
  }

  private restamp(push: unknown): unknown {
    if (this.seqShift === 0 || !isObject(push) || push.method !== 'event' || !isObject(push.params)) return push
    const { params } = push
    if (!isInt(params.seq)) return push
    const shift = this.view.switchesCommitted
    const revisions = shift + this.view.branchesCommitted
    const moved = (fields: Obj): Obj => ({
      ...fields,
      ...(isInt(fields.revision) ? { revision: fields.revision + revisions } : {}),
      ...(isInt(fields.execution_generation) ? { execution_generation: fields.execution_generation + shift } : {})
    })
    const payload = isObject(params.payload) ? moved(params.payload) : params.payload
    return { ...push, params: { ...moved(params), seq: params.seq + this.seqShift, payload } }
  }

  private track(params: Obj): void {
    const parsed = parseEvent(params)
    if (parsed.scope !== 'session') return
    const ended = parsed.event?.type === 'turn.ended'
    // An end frame with no generation is a cancelled queued message, not the end of the run (gateway/session_authority.py:886).
    if (parsed.stamp.generation === null && ended) return
    if (parsed.stamp.generation !== null) this.view.generation = Math.max(this.view.generation, parsed.stamp.generation)
    if (parsed.event === null) return
    const change = TRACK[parsed.event.type] as ((view: View, event: SessionEvent, payload: Obj) => void) | undefined
    change?.(this.view, parsed.event, isObject(params.payload) ? params.payload : {})
  }
}
