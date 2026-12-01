import { refusalOf } from './actor'
import { copyIdOf, DELETE_BOT_MS, FRESH_START, GENERATED_MAX_BYTES, MARK_SETS, parseBotDeleted, PICTURE_RULE, profilePath, PROFILES_PATH, PETS_PER_DRAW, type BotCreated, type BotDeleted, type BotDetails, type BotDraft, type BotEdit, type BotId, type BotMark, type BotStart, type PetChoice, type PetDrawn, type PetIdea, type PetPick, type PetSketch, type PetSketchId } from './domain/bots'
import type { Backup, BotModelSettings, Command, ModelMenu, ModelSaved, Outcome, Refusal } from './domain/command'
import type { BotManagers } from './domain/passwords'
import type { Plugin, PluginInstalled, PluginSwitched } from './domain/plugins'
import { parseTaskModels, SET_MODEL_PATH, TASK_MODELS_PATH, type TaskModel } from './domain/task-models'
import {
  COMPUTER_USE_STATUS_PATH, parseComputerUseStatus, parseSetupRun, parseSetupStarted, SETUP_PROGRESS_PATH, toolsetSetupPath, type ComputerUseStatus, type SetupRun
} from './domain/computer-use'
import { parseBotToolsets, parseToolsetSwitched, toolsetPath, TOOLSETS_PATH, type ToolsetsRead, type ToolsetSwitched } from './domain/toolsets'
import type { ModelId, ModelOption, SessionId } from './domain/session'
import type { Skill } from './domain/skills'
import type { Added, ServerSetup, Tested, ToolServer } from './domain/tool-servers'
import { NOT_CONNECTED } from './open'
import { METHOD_NOT_FOUND, Offline, RpcRefusal, TicketRefused, TimedOut, type CallHermes, type Connection } from './wire/link'
import {
  descriptionOf, parseBackupChain, parseBotAt, parseBotManagers, parseBotRecord, parseBots, parseCatalog, parseCliFailure, parseConfigured, parseConfigValue, parseConfirmAsked, parseCreated, parseConfigStamp, parseDetails, parseGenerated, parseImageProbe, parseModelMenu, parsePetDrafts, parsePetPicture, parsePets,
  parsePicture, parsePluginInstalled, parsePlugins, parseRestartNeeded, parseRuntimeCheck, parseSkillStates, parseSkillText, parseTested, parseToolsets, parseToolServers, type BackupEntry, type Configured, type ConfigValue
} from './wire/parse'

export type Wire = Pick<Connection, 'call' | 'as'>
export type Reasons = { readonly [code: number]: (message: string) => Refusal }

const CREATE_REASONS: Reasons = {
  [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't create bots from Highwing." }),
  4061: message => ({ kind: 'rejected', message, field: 'name' }),
  4062: message => ({ kind: 'rejected', message, field: 'name' }),
  // Not a refusal of the request: Hermes may have failed after it made the profile.
  5062: message => ({ kind: 'rejected', message: `Hermes may not have finished making the bot: ${message}` })
}
const EDIT_REASONS: Reasons = {
  [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't edit bots from Highwing." })
}
const PICTURE_REASONS: Reasons = {
  ...EDIT_REASONS,
  ...Object.fromEntries([4067, 4068, 4069, 4070].map(code => [code, () => ({ kind: 'rejected', message: PICTURE_RULE })]))
}

const DRAW_REASONS: Reasons = {
  [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't draw pictures." }),
  4071: () => ({ kind: 'rejected', message: 'Describe the picture first.' }),
  5071: message => ({ kind: 'rejected', message: `Hermes couldn't draw that picture: ${message}` })
}
const PET_REASONS: Reasons = {
  [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't list pets." })
}

const GONE: Outcome<never> = { ok: false, refusal: { kind: 'rejected', message: 'Hermes no longer has this bot.' } }
const CLASH: Outcome<never> = { ok: false, refusal: { kind: 'conflict', message: 'This bot changed elsewhere.' } }
const DONE: Outcome = { ok: true, value: undefined }

export async function guarded<T>(reasons: Reasons, work: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof Offline) return NOT_CONNECTED
    return { ok: false, refusal: error instanceof RpcRefusal ? reasons[error.code]?.(error.message) ?? refusalOf(error) : refusalOf(error) }
  }
}

function createParams({ name, description, model, persona }: BotDraft, start: BotStart) {
  return {
    name: name.trim(),
    ...(description.trim() === '' ? {} : { description: description.trim() }),
    ...(persona.trim() === '' ? {} : { soul: persona }),
    ...(model === null ? {} : { model: model.id, provider: model.provider }),
    ...(start.from === 'bot' ? { clone_from: start.bot } : start.skills ? {} : { no_skills: true }),
    share_auth: start.shareKeys,
    mirror_credentials: start.shareKeys
  }
}

/**
 * Whether the bot has a model it can use, for the profile's own pin and keys. Routed to the bot, since the canonical
 * check answers only for its own profile (gateway/session_readiness.py:18-26). Any failure, a Hermes without the call
 * included, says nothing, as Hermes desktop reads an errored check as unknown (tui_gateway/methods_config.py:31-43).
 */
export const modelProblem = (conn: Wire, bot: BotId): Promise<string | null> =>
  conn.as(bot).call('setup.runtime_check', { profile: bot }).then(parseRuntimeCheck, () => null)

const warnedOf = <T extends { readonly warnings: readonly string[] }>(made: T, set: Outcome<unknown>, words: string): T =>
  (set.ok ? made : { ...made, warnings: [...made.warnings, `${words} ${set.refusal.message}`] })

/** Hermes copies the launch profile's credentials into the new bot unless told not to, so a new bot has a provider. */
export async function createBot(conn: Wire, draft: BotDraft, picture: string | null, start: BotStart = FRESH_START): Promise<Outcome<BotCreated>> {
  const made = await guarded(CREATE_REASONS, async () => ({ ok: true, value: parseCreated(await conn.call('profiles.create', createParams(draft, start))) }))
  if (!made.ok) return made
  const pictured = picture === null ? made.value : warnedOf(made.value, await setBotPicture(conn, made.value.bot, picture), "its picture wasn't saved.")
  return { ok: true, value: { ...pictured, unready: await modelProblem(conn, pictured.bot) } }
}

const NOT_COPIED = new Set(['chat', 'created', 'pinned', 'hidden', 'image'])
const lookOf = (meta: { readonly [key: string]: unknown }) => Object.fromEntries(Object.entries(meta).filter(([key]) => !NOT_COPIED.has(key)))
const NO_PICTURE: Outcome<never> = { ok: false, refusal: { kind: 'rejected', message: 'Hermes sent no picture for it.' } }

/**
 * A copy of `source` under the first id no profile has, read from the live roster so a copy made elsewhere is counted: its config,
 * keys, persona, skills and memory through `clone_from`, then its description, its look titled "<name> (copy)" and its picture.
 * Once the copy exists, a look or picture Hermes doesn't take is a warning, as createBot's picture is.
 */
export async function duplicateBot(conn: Wire, source: BotId): Promise<Outcome<BotCreated>> {
  const read = await guarded(CREATE_REASONS, async () => ({ ok: true, value: await conn.call('profiles.list', LIST_ROWS) }))
  if (!read.ok) return read
  const facts = parseBots(read.value)
  const original = facts.find(bot => bot.id === source)
  const record = parseBotRecord(read.value, source)
  if (original === undefined || record === null) return GONE
  const copy = copyIdOf(source, new Set(facts.map(bot => bot.id)))
  const made = await guarded(CREATE_REASONS, async () => ({
    ok: true,
    value: parseCreated(await conn.call('profiles.create', { name: copy, clone_from: source, ...(original.description === null ? {} : { description: original.description }) }))
  }))
  if (!made.ok) return made
  const bot = made.value.bot
  const looked = await guarded(EDIT_REASONS, async () => {
    const params = { name: bot, ...recordWrite(lookOf(record.meta), { title: `${record.name} (copy)` }, null) }
    return edited(parseConfigured(await conn.call('profiles.configure', params), ['ui_meta']), ['ui_meta'])
  })
  const picture = original.picture ? await botPicture(conn, source) : null
  const pictured = picture === null ? DONE : !picture.ok ? picture : picture.value === null ? NO_PICTURE : await setBotPicture(conn, bot, picture.value)
  const copied = warnedOf(warnedOf(made.value, looked, "its name and look weren't copied."), pictured, "its picture wasn't copied.")
  return { ok: true, value: { ...copied, unready: await modelProblem(conn, bot) } }
}

/** With no session Hermes reads the profile's own config (tui_gateway/methods_complete.py:297-299, :320-334), so a bot with no chat has a list. */
export const botModels = (conn: Wire, bot: BotId | null): Promise<Outcome<ModelMenu>> =>
  guarded({}, async () => ({ ok: true, value: parseModelMenu(await (bot === null ? conn : conn.as(bot)).call('model.options', { explicit_only: true })) }))

const SAVED: Outcome<ModelSaved> = { ok: true, value: { saved: true } }

/** A costly model is pinned only once the call comes back with `confirm_expensive_model` (tui_gateway/methods_profiles.py:582-604). */
export const setBotModel = (conn: Wire, bot: BotId, model: ModelOption, confirm: boolean): Promise<Outcome<ModelSaved>> =>
  guarded(EDIT_REASONS, async () => {
    const reply = await conn.call('profiles.configure', { name: bot, model: model.id, provider: model.provider, ...(confirm ? { confirm_expensive_model: true } : {}) })
    const asked = parseConfirmAsked(reply)
    if (asked !== null) return { ok: true, value: { saved: false, confirm: asked } }
    const done = edited(parseConfigured(reply, ['model']), ['model'])
    return done.ok ? SAVED : done
  })

const BACKUP_REASONS: Reasons = { [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't change backup models from Highwing." }) }
const CLI_TIMEOUT_S = 60

type Calls = ReturnType<Wire['as']>

/** `cli.exec` runs in the gateway's own home, so `-p` names the bot. Without it the CLI may follow the sticky active profile (hermes_cli/main.py:431-460). */
const hermesCli = (calls: Calls, bot: BotId, argv: readonly string[]) => calls.call('cli.exec', { argv: ['-p', bot, ...argv], timeout: CLI_TIMEOUT_S })

const rejected = (message: string): Outcome<never> => ({ ok: false, refusal: { kind: 'rejected', message } })

/** `legacy`: the config holds a `fallback_model`, which a rewrite of the chain takes out, as `hermes fallback` does (hermes_cli/fallback_cmd.py:27-30). */
interface Chain { readonly entries: readonly BackupEntry[]; readonly legacy: boolean }

async function readChain(calls: Calls, bot: BotId): Promise<Outcome<Chain>> {
  const read = (key: string) => hermesCli(calls, bot, ['config', 'get', key, '--json']).then(parseConfigValue)
  const [providers, legacy] = await Promise.all([read('fallback_providers'), read('fallback_model')])
  if (providers.is === 'failed') return rejected(providers.words)
  if (legacy.is === 'failed') return rejected(legacy.words)
  const valueOf = (held: ConfigValue) => (held.is === 'value' ? held.value : null)
  return { ok: true, value: { entries: parseBackupChain(valueOf(providers), valueOf(legacy)), legacy: legacy.is === 'value' } }
}

function backupOf([first, ...rest]: readonly BackupEntry[]): Backup {
  return first === undefined ? { state: 'none' } : { state: 'set', model: { id: first.model as ModelId, provider: first.provider }, more: rest.length }
}

export const botModelSettings = (conn: Wire, bot: BotId): Promise<Outcome<BotModelSettings>> =>
  guarded({}, async () => {
    const calls = conn.as(bot)
    const [menu, chain] = await Promise.all([calls.call('model.options', { explicit_only: true }).then(parseModelMenu), guarded(BACKUP_REASONS, () => readChain(calls, bot))])
    const backup: Backup = chain.ok ? backupOf(chain.value.entries) : { state: 'unknown', words: chain.refusal.message }
    return { ok: true, value: { options: menu.options, main: menu.fallback, backup } }
  })

const SECRET_KEYS = new Set(['api_key', 'apikey', 'key', 'token', 'access_token', 'refresh_token', 'id_token', 'secret', 'client_secret', 'password', 'passwd', 'authorization', 'private_key', 'bearer', 'jwt'])
const SECRET_ENDINGS = ['_api_key', '_token', '_secret', '_password', '_key', '_access_key']
const ENV_PLACEHOLDER = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/

/** `config get` masks a credential an entry holds (hermes_cli/config.py:2729-2748, :3300-3306), so writing that entry back would save the mask over the key. */
const holdsKey = (entry: BackupEntry['asHeld']) => Object.entries(entry).some(([key, value]) => {
  const leaf = key.toLowerCase().replaceAll('-', '_')
  const secret = SECRET_KEYS.has(leaf) || SECRET_ENDINGS.some(ending => leaf.endsWith(ending))
  return secret && (typeof value === 'number' || (typeof value === 'string' && value !== '' && !ENV_PLACEHOLDER.test(value)))
})

const KEEPS_KEY = "One of this bot's backups keeps its own key, which Highwing can't copy. Change its backups with hermes fallback on the Hermes machine."

function withFirstBackup(entries: readonly BackupEntry[], { id, provider }: ModelOption): readonly BackupEntry['asHeld'][] {
  const at = entries.findIndex(entry => entry.provider === provider && entry.model === id)
  return [entries[at]?.asHeld ?? { provider, model: id }, ...entries.flatMap((entry, index) => (index === 0 || index === at ? [] : [entry.asHeld]))]
}

export const setBotBackup = (conn: Wire, bot: BotId, model: ModelOption | null): Promise<Outcome> =>
  guarded(BACKUP_REASONS, async () => {
    const calls = conn.as(bot)
    const read = await readChain(calls, bot)
    if (!read.ok) return read
    const chain = model === null ? [] : withFirstBackup(read.value.entries, model)
    if (chain.some(holdsKey)) return rejected(KEEPS_KEY)
    // --force: Hermes refuses to replace a fallback_providers written as one mapping without it (hermes_cli/config_section_guard.py:45-61).
    const failed = parseCliFailure(await hermesCli(calls, bot, ['config', 'set', '--force', 'fallback_providers', JSON.stringify(chain)]))
      ?? (read.value.legacy ? parseCliFailure(await hermesCli(calls, bot, ['config', 'unset', 'fallback_model'])) : null)
    return failed === null ? DONE : rejected(failed)
  })

const NO_STAMP: Outcome<never> = { ok: false, refusal: { kind: 'unsupported', message: "This Hermes doesn't say when its config changes." } }

/** With no session `config.get mtime` reads the profile's own config.yaml (gateway/session_config.py:96-98). */
export const configStamp = (conn: Wire, bot: BotId | null): Promise<Outcome<string>> =>
  guarded({}, async () => {
    const stamp = parseConfigStamp(await (bot === null ? conn : conn.as(bot)).call('config.get', { key: 'mtime' }))
    return stamp === null ? NO_STAMP : { ok: true, value: stamp }
  })

const LIST_ROWS = { include_sessions: false } as const

export const describeBot = (conn: Wire, bot: BotId): Promise<Outcome<BotDetails>> =>
  guarded(EDIT_REASONS, async () => {
    const [described, listed] = await Promise.all([conn.call('profiles.describe', { name: bot }), conn.call('profiles.list', LIST_ROWS)])
    const details = parseDetails(described, listed, bot)
    return details === null ? GONE : { ok: true, value: details }
  })

const SECTION_WORDS: { readonly [section: string]: string } = { ui_meta: 'name', description: 'description', soul: 'persona' }

const inWords = (items: readonly string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

const unsaved = (sections: readonly string[]): Outcome =>
  ({ ok: false, refusal: { kind: 'rejected', message: `Hermes didn't save the ${inWords(sections.map(section => SECTION_WORDS[section] ?? section))}.` } })

function edited(configured: Configured, sent: readonly string[]): Outcome {
  switch (configured.is) {
    case 'saved': return DONE
    case 'clash': return CLASH
    case 'unsaved': return unsaved(configured.sections)
    case 'unreported': return unsaved(sent)
  }
}

/**
 * Hermes replaces the Bots plugin's record whole, so a write is the record as Hermes holds it now with `patch` on
 * top. `revision` is the one the record was read at, so a write made elsewhere since is refused; null for a Hermes
 * that keeps no revisions.
 */
function recordWrite(meta: { readonly [key: string]: unknown }, patch: { readonly [key: string]: unknown }, revision: number | null) {
  // Hermes's own Bots plugin drops `chat` on every write of the record (hermes-bots/data.ts:388).
  const kept = Object.fromEntries(Object.entries(meta).filter(([key]) => key !== 'chat'))
  return {
    ui_meta: { 'hermes-bots': { ...kept, ...patch } },
    ...(revision === null ? {} : { ui_meta_expected_revisions: { 'hermes-bots': revision } })
  }
}

/** The name shown is the Bots plugin's `title`, not the profile's name, which stays the bot's id. */
async function renamed(conn: Wire, bot: BotId, name: string, revision: number | null) {
  const record = parseBotRecord(await conn.call('profiles.list', LIST_ROWS), bot)
  return record === null ? null : recordWrite(record.meta, { title: name.trim() }, revision)
}

export const editBot = (conn: Wire, bot: BotId, { name, description, persona }: BotEdit, revision: number | null): Promise<Outcome> =>
  guarded(EDIT_REASONS, async () => {
    const rename = name === undefined ? {} : await renamed(conn, bot, name, revision)
    if (rename === null) return GONE
    const params = { name: bot, ...rename, ...(description === undefined ? {} : { description }), ...(persona === undefined ? {} : { soul: persona }) }
    const sent = Object.keys(SECTION_WORDS).filter(section => section in params)
    return edited(parseConfigured(await conn.call('profiles.configure', params), sent), sent)
  })

const NO_CHANGES: Refusal = { kind: 'unsupported', message: "This Hermes can't change bots from Highwing." }
const MARK_REASONS: Reasons = { [METHOD_NOT_FOUND]: () => NO_CHANGES }
const MARK_ATTEMPTS = 3
const NO_PROFILE = 4064

const didnt = (kind: 'conflict' | 'rejected', mark: BotMark, name: string): Outcome<never> =>
  ({ ok: false, refusal: { kind, message: `Hermes didn't ${mark} ${name}. Try again.` } })

export const markBot = (conn: Wire, bot: BotId, mark: BotMark): Promise<Outcome> =>
  guarded(MARK_REASONS, async () => {
    const { flag, on } = MARK_SETS[mark]
    const read = async () => parseBotRecord(await conn.call('profiles.list', LIST_ROWS), bot)
    let name: string = bot
    for (let attempt = 0; attempt < MARK_ATTEMPTS; attempt++) {
      const record = await read()
      if (record === null) return GONE
      name = record.name
      const reply = await conn.call('profiles.configure', { name: bot, ...recordWrite(record.meta, { [flag]: on }, record.revision) }).catch(async (error: unknown) => {
        // Hermes also answers 4064 when the profile or its config is unavailable, so only a read that misses the bot means it is gone.
        if (error instanceof RpcRefusal && error.code === NO_PROFILE && (await read()) === null) return null
        throw error
      })
      if (reply === null) return GONE
      const configured = parseConfigured(reply, ['ui_meta'])
      switch (configured.is) {
        case 'saved': return DONE
        case 'clash': continue
        case 'unsaved': return didnt('rejected', mark, name)
        case 'unreported': return { ok: false, refusal: NO_CHANGES }
      }
    }
    return didnt('conflict', mark, name)
  })

export const setBotPicture = (conn: Wire, bot: BotId, data: string | null): Promise<Outcome> =>
  guarded(PICTURE_REASONS, async () => {
    await conn.call('profiles.set_asset', data === null ? { name: bot, asset: 'avatar', clear: true } : { name: bot, asset: 'avatar', data })
    return DONE
  })

export const botPicture = (conn: Wire, bot: BotId): Promise<Outcome<string | null>> =>
  guarded(EDIT_REASONS, async () => ({ ok: true, value: parsePicture(await conn.call('profiles.get_asset', { name: bot, asset: 'avatar' })) }))

export const canGeneratePicture = (conn: Wire): Promise<Outcome<boolean>> =>
  guarded({}, async () => {
    try {
      return { ok: true, value: parseImageProbe(await conn.call('image.generate', { probe: true })) }
    } catch (error) {
      if (error instanceof RpcRefusal && error.code === METHOD_NOT_FOUND) return { ok: true, value: false }
      throw error
    }
  })

export const generatePicture = (conn: Wire, prompt: string): Promise<Outcome<string>> =>
  guarded(DRAW_REASONS, async () => parseGenerated(await conn.call('image.generate', { prompt, aspect_ratio: 'square', max_bytes: GENERATED_MAX_BYTES })))

export const listPets = (conn: Wire): Promise<Outcome<readonly PetChoice[]>> =>
  guarded(PET_REASONS, async () => ({ ok: true, value: parsePets(await conn.call('pet.gallery', {})) }))

const PET_DRAW_REASONS: Reasons = {
  [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't draw pets." }),
  // No image backend, a provider that failed, or no usable draft. Hermes's words say which, and name the fix (`hermes tools`).
  5031: message => ({ kind: 'rejected', message: `Hermes couldn't draw a pet: ${message}` })
}
const DRAW_TIMEOUT_MS = 180_000
const CONCEPT_MAX = 300

const clipped = (words: string) => [...words.trim()].slice(0, CONCEPT_MAX).join('')

const petConcept = ({ name, description }: Pick<BotDetails, 'name' | 'description'>): string =>
  clipped(`a helper named ${name.trim()}${description.trim() === '' ? '' : `. What it does: ${description.trim()}`}`)

const drawPets = (conn: Wire, prompt: string, count: number): Promise<Outcome<readonly [string, ...string[]]>> =>
  conn.call('pet.generate', { prompt, count }, DRAW_TIMEOUT_MS).then(parsePetDrafts, (error: unknown) => {
    if (error instanceof TimedOut) return rejected('Hermes took too long to draw a pet.')
    throw error
  })

/** Sketches a window has not kept yet. Past this many, the oldest is let go and keeping it is refused. */
const SKETCHES_HELD = 32
const SKETCH_GONE: Outcome<never> = rejected('That pet is gone. Draw again.')
const NO_THUMB: Outcome<never> = rejected("Hermes has no picture of that pet yet. Choose another.")

export interface PetDraws {
  draw(bot: BotId): Promise<Outcome<PetDrawn>>
  sketch(bot: BotId, idea: PetIdea): Promise<Outcome<readonly PetSketch[]>>
  use(bot: BotId, pet: PetPick): Promise<Outcome>
  overrule<T>(bot: BotId, write: () => Promise<T>): Promise<T>
}

interface Wish { wanted: boolean; storing: Promise<unknown> | null }

export function petDraws(conn: Wire): PetDraws {
  const drawing = new Map<BotId, { readonly done: Promise<Outcome<PetDrawn>>; readonly wish: Wish }>()
  const sketches = new Map<PetSketchId, { readonly bot: BotId; readonly picture: string }>()
  let sketched = 0
  const start = (bot: BotId) => {
    const wish: Wish = { wanted: true, storing: null }
    const done = guarded(PET_DRAW_REASONS, async (): Promise<Outcome<PetDrawn>> => {
      const details = await describeBot(conn, bot)
      if (!details.ok) return details
      if (!wish.wanted) return { ok: true, value: 'dropped' }
      const drawn = await drawPets(conn, petConcept(details.value), 1)
      if (!drawn.ok) return drawn
      if (!wish.wanted) return { ok: true, value: 'dropped' }
      const storing = setBotPicture(conn, bot, drawn.value[0])
      wish.storing = storing
      const stored = await storing
      return stored.ok ? { ok: true, value: 'kept' } : stored
    }).finally(() => {
      if (drawing.get(bot)?.wish === wish) drawing.delete(bot)
    })
    drawing.set(bot, { done, wish })
    return done
  }
  const hold = (bot: BotId, picture: string): PetSketch => {
    const id = `${++sketched}` as PetSketchId
    sketches.set(id, { bot, picture })
    for (const old of sketches.keys()) {
      if (sketches.size <= SKETCHES_HELD) break
      sketches.delete(old)
    }
    return { id, picture }
  }
  const pictureOf = async (bot: BotId, pet: PetPick): Promise<Outcome<string>> => {
    if (pet.from === 'drawn') {
      const held = sketches.get(pet.sketch)
      return held === undefined || held.bot !== bot ? SKETCH_GONE : { ok: true, value: held.picture }
    }
    const thumb = await petPicture(conn, pet.slug, pet.url)
    return !thumb.ok ? thumb : thumb.value === null ? NO_THUMB : { ok: true, value: thumb.value }
  }
  const promptOf = async (bot: BotId, idea: PetIdea): Promise<Outcome<string>> => {
    if (idea.from === 'words') return { ok: true, value: clipped(idea.words) }
    const details = await describeBot(conn, bot)
    return details.ok ? { ok: true, value: petConcept(details.value) } : details
  }
  const overrule = async <T>(bot: BotId, write: () => Promise<T>): Promise<T> => {
    const wish = drawing.get(bot)?.wish
    if (wish !== undefined) {
      wish.wanted = false
      await wish.storing
    }
    return write()
  }
  return {
    draw: bot => {
      const held = drawing.get(bot)
      return held !== undefined && held.wish.wanted ? held.done : start(bot)
    },
    sketch: (bot, idea) => guarded(PET_DRAW_REASONS, async (): Promise<Outcome<readonly PetSketch[]>> => {
      const prompt = await promptOf(bot, idea)
      if (!prompt.ok) return prompt
      const drawn = await drawPets(conn, prompt.value, PETS_PER_DRAW)
      return drawn.ok ? { ok: true, value: drawn.value.map(picture => hold(bot, picture)) } : drawn
    }),
    use: async (bot, pet) => {
      const picture = await pictureOf(bot, pet)
      return picture.ok ? overrule(bot, () => setBotPicture(conn, bot, picture.value)) : picture
    },
    overrule
  }
}

const SKILL_REASONS: Reasons = { [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't list skills from Highwing." }), [NO_PROFILE]: () => GONE.refusal }

type SkillWire = Pick<Connection, 'call' | 'as' | 'home'>

const UNNAMED: Outcome<never> = { ok: false, refusal: { kind: 'unsupported', message: "This Hermes doesn't say which bot it runs as." } }

/** The bot the gateway runs as. `profiles.describe` needs a name, so `bot` null reads that one. */
const launchBot = async (conn: SkillWire): Promise<BotId | null> =>
  conn.home === null ? null : parseBotAt(await conn.call('profiles.list', LIST_ROWS), conn.home)

/** `learning.detail` takes only an id and reads the gateway's own profile (agent/learning_mutations.py:151-159), so only the launch bot's skills can be read. */
const skillMarkdown = async (conn: SkillWire, name: string): Promise<string> => parseSkillText(await conn.call('learning.detail', { id: name })) ?? ''

/** A skill's description is the catalog's, which lists enabled skills only. One the catalog skips (a disabled one) has the `description:` of its own SKILL.md on the launch bot, and none on another. */
export const readSkills = (conn: SkillWire, bot: BotId | null): Promise<Outcome<readonly Skill[]>> =>
  guarded(SKILL_REASONS, async () => {
    const launched = launchBot(conn)
    // Asked before the catalog: Hermes answers a socket's calls in arrival order and waits out `commands.catalog`, but hands `profiles.*` to a worker pool (tui_gateway/ws.py:95, server.py:187).
    const describing = bot === null ? launched.then(name => (name === null ? null : conn.call('profiles.describe', { name }))) : conn.call('profiles.describe', { name: bot })
    const [launch, described, catalog] = await Promise.all([
      launched,
      describing,
      (bot === null ? conn : conn.as(bot)).call('commands.catalog', {}).then(parseCatalog).catch(() => [])
    ])
    if (described === null) return UNNAMED
    const profile = bot ?? launch
    const said = new Map(catalog.flatMap(entry => (entry.kind === 'skill' ? [[entry.name.toLowerCase(), entry.description] as const] : [])))
    const skills = await Promise.all(parseSkillStates(described).map(async ({ name, enabled }) => ({
      name, enabled, description: said.get(name.toLowerCase()) ?? (profile === launch ? descriptionOf(await skillMarkdown(conn, name).catch(() => '')) : '')
    })))
    return { ok: true, value: skills.sort((a, b) => a.name.localeCompare(b.name)) }
  })

export const skillText = (conn: SkillWire, bot: BotId | null, name: string): Promise<Outcome<string>> =>
  guarded({}, async () => {
    const launch = await launchBot(conn)
    if (launch === null || (bot ?? launch) !== launch) return { ok: false, refusal: { kind: 'unsupported', message: "This Hermes can show only the SKILL.md files of the bot it runs as." } }
    const text = parseSkillText(await conn.call('learning.detail', { id: name }))
    return text === null ? { ok: false, refusal: { kind: 'rejected', message: `Hermes has no SKILL.md for ${name}.` } } : { ok: true, value: text }
  })

const SKILL_GONE: Outcome<never> = { ok: false, refusal: { kind: 'rejected', message: 'Hermes no longer has this skill.' } }

/**
 * Hermes replaces the profile's disabled list whole, so it is sent as the list Hermes gives now with this one skill moved.
 * Hermes saves an essential skill as on and still says it saved (hermes_cli/skills_config.py:43-47), so the skill is read back.
 */
export const setSkill = (conn: SkillWire, bot: BotId | null, name: string, enabled: boolean): Promise<Outcome> =>
  guarded(SKILL_REASONS, async () => {
    const profile = bot ?? await launchBot(conn)
    if (profile === null) return UNNAMED
    const states = async () => parseSkillStates(await conn.call('profiles.describe', { name: profile }))
    const skills = await states()
    if (!skills.some(skill => skill.name === name)) return SKILL_GONE
    const disabled = skills.filter(skill => (skill.name === name ? !enabled : !skill.enabled)).map(skill => skill.name)
    const configured = parseConfigured(await conn.call('profiles.configure', { name: profile, disabled_skills: disabled }), ['skills'])
    const kept = configured.is === 'saved' && (await states()).find(skill => skill.name === name)?.enabled === enabled
    return kept ? DONE : { ok: false, refusal: { kind: 'rejected', message: `Hermes kept ${name} ${enabled ? 'off' : 'on'}.` } }
  })

/** Hermes fetches a sheet only from petdex (agent/pet/store.py:240), so a `url` the window names reaches no other host. */
export const petPicture = (conn: Wire, slug: string, url: string | null): Promise<Outcome<string | null>> =>
  guarded(PET_REASONS, async () => ({ ok: true, value: parsePetPicture(await conn.call('pet.thumb', url === null ? { slug } : { slug, url })) }))

/** Hermes answers every vault failure with 5095 and its own words, such as the manager tool's reason an unlock failed. */
const VAULT_REASONS: Reasons = {
  [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't set up password managers from Highwing." }),
  5095: message => ({ kind: 'rejected', message })
}

type PasswordCommand = Extract<Command, { do: 'passwordManagers' | 'usePasswordManager' | 'unlockPasswordManager' | 'lockPasswordManager' }>

function change(calls: ReturnType<Wire['as']>, command: PasswordCommand): Promise<unknown> | null {
  switch (command.do) {
    case 'passwordManagers': return null
    case 'usePasswordManager': return calls.call('vault.source.set', { name: command.manager, enabled: command.use })
    case 'unlockPasswordManager': return calls.call('vault.unlock', { name: command.manager, password: command.password })
    case 'lockPasswordManager': return calls.call('vault.lock', { name: command.manager })
  }
}

/** `vault.list` can launch Chrome for the browser login source (tui_gateway/methods_vault.py:230-234), so it is asked only to count an unlocked manager's logins. */
async function loginsOf(calls: ReturnType<Wire['as']>) {
  try {
    return await calls.call('vault.list', {})
  } catch (error) {
    if (error instanceof RpcRefusal) return null
    throw error
  }
}

export const passwordManagers = (conn: Wire, command: PasswordCommand): Promise<Outcome<BotManagers>> =>
  guarded(VAULT_REASONS, async () => {
    const calls = conn.as(command.bot)
    await change(calls, command)
    const sources = await calls.call('vault.sources', {})
    const uncounted = parseBotManagers(command.bot, sources, null)
    if (!uncounted.managers.some(manager => manager.state.at === 'ready')) return { ok: true, value: uncounted }
    return { ok: true, value: parseBotManagers(command.bot, sources, await loginsOf(calls)) }
  })

const NO_TOOL_SERVERS: Refusal = { kind: 'unsupported', message: "This Hermes can't manage tool servers from Highwing." }
const SERVER_TAKEN = 4090
const NO_SERVER = 4064
const LIST_REASONS: Reasons = { [METHOD_NOT_FOUND]: () => NO_TOOL_SERVERS }
const ADD_REASONS: Reasons = {
  ...LIST_REASONS,
  [SERVER_TAKEN]: () => ({ kind: 'rejected', message: "There's already a tool server with that name.", field: 'name' }),
  // 4001 is also how Hermes refuses a call it cannot read, so only the safety check gets its own words.
  4001: message => ({ kind: 'rejected', message: /suspicious/.test(message) ? "Hermes won't add that command because it looks unsafe to run." : `Hermes refused: ${message}` }),
  4063: () => ({ kind: 'rejected', message: 'Hermes needs a web address or a command to add a tool server.' })
}
const REMOVE_REASONS: Reasons = {
  ...LIST_REASONS,
  [SERVER_TAKEN]: () => ({ kind: 'rejected', message: 'A plugin provides that tool server, so only the plugin can remove it.' })
}

async function readServers(hermes: Pick<Connection, 'call'>): Promise<readonly ToolServer[]> {
  const [listed, status] = await Promise.all([hermes.call('mcp.servers.list', {}), hermes.call('mcp.servers.status', {})])
  return parseToolServers(listed, status)
}

const scoped = (conn: Wire, bot: BotId | null) => (bot === null ? conn : conn.as(bot))

export const toolServers = (conn: Wire, bot: BotId | null): Promise<Outcome<readonly ToolServer[]>> =>
  guarded(LIST_REASONS, async () => ({ ok: true, value: await readServers(scoped(conn, bot)) }))

const configOf = (setup: ServerSetup) => setup.kind === 'address'
  ? { url: setup.url, ...(setup.headers.length === 0 ? {} : { headers: Object.fromEntries(setup.headers.map(({ name, value }) => [name, value])) }) }
  : { command: setup.command, ...(setup.args.length === 0 ? {} : { args: [...setup.args] }) }

const dropServer = (hermes: Pick<Connection, 'call'>, name: string) => hermes.call('mcp.servers.remove', { name })

/** `mcp.servers.test` probes only a saved server, so a server that fails the probe, or that could not be probed, is taken out again. */
async function probed(hermes: Pick<Connection, 'call'>, name: string): Promise<Tested> {
  const tested = await hermes.call('mcp.servers.test', { name }).then(parseTested, async (error: unknown) => {
    await dropServer(hermes, name).catch(() => undefined)
    throw error
  })
  if (!tested.ok) await dropServer(hermes, name)
  return tested
}

export const addToolServer = (conn: Wire, bot: BotId | null, setup: ServerSetup): Promise<Outcome<Added>> =>
  guarded(ADD_REASONS, async () => {
    const hermes = scoped(conn, bot)
    await hermes.call('mcp.servers.add', { name: setup.name, config: configOf(setup) })
    const tested = await probed(hermes, setup.name)
    return { ok: true, value: { tested, servers: await readServers(hermes) } }
  })

const PLUGIN_REASONS: Reasons = { [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't list its plugins." }) }

export const listPlugins = (conn: Wire, bot: BotId | null): Promise<Outcome<readonly Plugin[]>> =>
  guarded(PLUGIN_REASONS, async () => ({ ok: true, value: parsePlugins(await scoped(conn, bot).call('plugins.manage', { action: 'list' })) }))

const NO_PLUGIN_SWITCH: Refusal = { kind: 'unsupported', message: "This Hermes can't turn plugins on or off." }
const PLUGIN_SWITCH_REASONS: Reasons = {
  [METHOD_NOT_FOUND]: () => NO_PLUGIN_SWITCH,
  // An older Hermes lists plugins and answers any other action as unknown (tui_gateway/methods_tools.py:1415-1421).
  4017: () => NO_PLUGIN_SWITCH,
  5026: message => ({ kind: 'rejected', message })
}

export const setPlugin = (conn: Wire, bot: BotId | null, key: string, enabled: boolean): Promise<Outcome<PluginSwitched>> =>
  guarded(PLUGIN_SWITCH_REASONS, async () => {
    const hermes = scoped(conn, bot)
    const restart = parseRestartNeeded(await hermes.call('plugins.manage', { action: 'toggle', key, enable: enabled }))
    return { ok: true, value: { plugins: parsePlugins(await hermes.call('plugins.manage', { action: 'list' })), restart } }
  })

const INSTALL_REASONS: Reasons = {
  [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't install plugins." }),
  5026: message => ({ kind: 'rejected', message })
}

export const installPlugin = (conn: Wire, bot: BotId | null, name: string): Promise<Outcome<PluginInstalled>> =>
  guarded(INSTALL_REASONS, async () => parsePluginInstalled(await scoped(conn, bot).call('plugins.manage', { action: 'install', catalog_name: name, enable: true }), name))

const TOOLSET_REASONS: Reasons = { [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't list its tools." }) }

/** A route this Hermes lacks answers 404 or 405, and a ticket bound to another profile answers 403 (dashboard_auth/native_http.py:45-59), as one whose `--serve` ignores the profile does. */
const NO_TOOLSET_ROUTE: ReadonlySet<number> = new Set([403, 404, 405])
const CANT_SWITCH = "This Hermes can't switch toolsets from Highwing."
const TOOLSETS_UNREACHED = "Highwing couldn't reach Hermes's toolset settings, so it can't switch them now."

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)
/** A switch may run the toolset's setup before Hermes answers. */
const TOOLSET_MS = 30_000

export async function listToolsets(conn: Wire, call: CallHermes, bot: BotId | null, sessionId: SessionId | null): Promise<Outcome<ToolsetsRead>> {
  const answer = await call({ method: 'GET', path: TOOLSETS_PATH, profile: bot, ms: TOOLSET_MS }).catch(() => null)
  const listed = answer?.status === 200 ? parseBotToolsets(answer.body) : null
  if (listed !== null) return { ok: true, value: { toolsets: listed, locked: null } }
  const locked = answer !== null && NO_TOOLSET_ROUTE.has(answer.status) ? CANT_SWITCH : TOOLSETS_UNREACHED
  return guarded(TOOLSET_REASONS, async () => ({
    ok: true,
    value: { toolsets: parseToolsets(await conn.call('tools.list', sessionId === null ? {} : { session_id: sessionId })), locked }
  }))
}

export async function setToolset(call: CallHermes, bot: BotId | null, name: string, enabled: boolean): Promise<Outcome<ToolsetSwitched>> {
  const answer = await call({ method: 'PUT', path: toolsetPath(name), profile: bot, profileIn: 'query', json: { enabled }, ms: TOOLSET_MS }).catch(() => null)
  if (answer !== null && NO_TOOLSET_ROUTE.has(answer.status)) return { ok: false, refusal: { kind: 'unsupported', message: CANT_SWITCH } }
  if (answer?.status === 400) {
    const { body } = answer
    const detail = typeof body === 'object' && body !== null && 'detail' in body && typeof body.detail === 'string' ? body.detail.trim() : ''
    return { ok: false, refusal: { kind: 'rejected', message: detail === '' ? `Hermes wouldn't switch ${name}.` : sentence(detail) } }
  }
  const switched = answer?.status === 200 ? parseToolsetSwitched(answer.body, { name, enabled }) : null
  return switched === null ? { ok: false, refusal: { kind: 'offline', message: `Highwing couldn't reach Hermes, so ${name} wasn't switched.` } } : { ok: true, value: switched }
}

const CANT_READ_COMPUTER_USE = "This Hermes can't say whether computer use is ready."
const CANT_INSTALL = "This Hermes can't install tools from Highwing."
const REACH = "Highwing couldn't reach Hermes."

/** The probe runs `cua-driver doctor` on the Hermes machine, which takes a few seconds. */
const COMPUTER_USE_MS = 30_000

export async function readComputerUse(call: CallHermes, bot: BotId | null): Promise<Outcome<ComputerUseStatus>> {
  const answer = await call({ method: 'GET', path: COMPUTER_USE_STATUS_PATH, profile: bot, ms: COMPUTER_USE_MS }).catch(() => null)
  if (answer !== null && NO_TOOLSET_ROUTE.has(answer.status)) return { ok: false, refusal: { kind: 'unsupported', message: CANT_READ_COMPUTER_USE } }
  const status = answer?.status === 200 ? parseComputerUseStatus(answer.body) : null
  return status === null ? { ok: false, refusal: { kind: 'offline', message: REACH } } : { ok: true, value: status }
}

export async function startToolsetSetup(call: CallHermes, bot: BotId | null, toolset: string, key: string): Promise<Outcome> {
  const answer = await call({ method: 'POST', path: toolsetSetupPath(toolset), profile: bot, json: { key }, ms: TOOLSET_MS }).catch(() => null)
  if (answer !== null && NO_TOOLSET_ROUTE.has(answer.status)) return { ok: false, refusal: { kind: 'unsupported', message: CANT_INSTALL } }
  if (answer?.status === 400 || answer?.status === 500) {
    const detail = detailOf(answer.body)
    return { ok: false, refusal: { kind: 'rejected', message: detail === null ? `Hermes wouldn't run the setup for ${toolset}.` : sentence(detail) } }
  }
  if (answer?.status === 200 && parseSetupStarted(answer.body)) return { ok: true, value: undefined }
  return { ok: false, refusal: { kind: 'offline', message: `${REACH} The setup for ${toolset} didn't start.` } }
}

export async function readToolsetSetup(call: CallHermes, bot: BotId | null): Promise<Outcome<SetupRun>> {
  const answer = await call({ method: 'GET', path: SETUP_PROGRESS_PATH, profile: bot, ms: TOOLSET_MS }).catch(() => null)
  if (answer !== null && NO_TOOLSET_ROUTE.has(answer.status)) return { ok: false, refusal: { kind: 'unsupported', message: CANT_INSTALL } }
  const run = answer?.status === 200 ? parseSetupRun(answer.body) : null
  return run === null ? { ok: false, refusal: { kind: 'offline', message: REACH } } : { ok: true, value: run }
}

const CANT_SET_TASKS = "This Hermes can't set side-task models from Highwing. Update Hermes."
const TASKS_UNSURE = "Highwing couldn't tell whether Hermes saved that change."
const TASK_REFUSED = "Hermes didn't change that side task."
const RESET_TASKS = '__reset__'

/** Ticket refusals of a Hermes that predates profile-bound tickets. Any other refusal, or none named, means Hermes is not there to reach. */
const CANT_MINT: ReadonlySet<string | null> = new Set(['unsupported_purpose', 'invalid_request'])

/** An answer, or `unminted` when Hermes can't mint a ticket for the request, as a Hermes that predates the HTTP routes can't. null: no answer. */
async function askTasks(call: CallHermes, ask: Parameters<CallHermes>[0]): Promise<Awaited<ReturnType<CallHermes>> | 'unminted' | null> {
  return call(ask).catch((error: unknown) => (error instanceof TicketRefused && CANT_MINT.has(error.code) ? 'unminted' : null))
}

export async function readTaskModels(call: CallHermes, bot: BotId): Promise<Outcome<readonly TaskModel[]>> {
  const answer = await askTasks(call, { method: 'GET', path: TASK_MODELS_PATH, profile: bot, ms: TOOLSET_MS })
  if (answer === 'unminted' || (answer !== null && NO_TOOLSET_ROUTE.has(answer.status))) return { ok: false, refusal: { kind: 'unsupported', message: CANT_SET_TASKS } }
  if (answer?.status === 200) {
    const tasks = parseTaskModels(answer.body)
    return tasks === null ? { ok: false, refusal: { kind: 'unsupported', message: "Hermes answered with side tasks Highwing can't read." } } : { ok: true, value: tasks }
  }
  return { ok: false, refusal: { kind: 'offline', message: "Highwing couldn't reach Hermes to read its side tasks." } }
}

async function writeTaskModel(call: CallHermes, bot: BotId, json: Readonly<Record<string, unknown>>): Promise<Outcome<ModelSaved>> {
  const answer = await askTasks(call, { method: 'POST', path: SET_MODEL_PATH, profile: bot, profileIn: 'query', json, ms: TOOLSET_MS })
  if (answer === 'unminted' || (answer !== null && NO_TOOLSET_ROUTE.has(answer.status))) return { ok: false, refusal: { kind: 'unsupported', message: CANT_SET_TASKS } }
  const fields: Readonly<Record<string, unknown>> = typeof answer?.body === 'object' && answer.body !== null ? (answer.body as Readonly<Record<string, unknown>>) : {}
  if (answer?.status === 400 || answer?.status === 503) {
    const detail = typeof fields.detail === 'string' ? fields.detail.trim() : ''
    return { ok: false, refusal: { kind: 'rejected', message: detail === '' ? TASK_REFUSED : sentence(detail) } }
  }
  if (answer?.status === 200) {
    if (fields.ok === true) return SAVED
    const message = fields.confirm_message
    if (fields.confirm_required === true && typeof message === 'string' && message.trim() !== '') return { ok: true, value: { saved: false, confirm: message.trim() } }
  }
  return { ok: false, refusal: { kind: 'offline', message: TASKS_UNSURE } }
}

/** A costly model is saved only once the call comes back with `confirm_expensive_model` (models.py:400-451). Leaving `reasoning_effort` out keeps the task's own. */
export const setTaskModel = (call: CallHermes, bot: BotId, task: string, model: ModelOption | null, confirm: boolean): Promise<Outcome<ModelSaved>> =>
  writeTaskModel(call, bot, {
    scope: 'auxiliary', task, provider: model === null ? 'auto' : model.provider, model: model === null ? '' : model.id,
    ...(confirm && model !== null ? { confirm_expensive_model: true } : {})
  })

export async function resetTaskModels(call: CallHermes, bot: BotId): Promise<Outcome> {
  const done = await writeTaskModel(call, bot, { scope: 'auxiliary', task: RESET_TASKS, provider: 'auto', model: '' })
  return done.ok ? { ok: true, value: undefined } : done
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => value !== null && typeof value === 'object' && !Array.isArray(value)
const detailOf = (body: unknown): string | null => (isRecord(body) && typeof body.detail === 'string' && body.detail.trim() !== '' ? body.detail.trim() : null)

/**
 * Whether this Hermes serves `DELETE /api/profiles/{name}`, which can't be asked without deleting. `GET /api/profiles` joined
 * the same router in the same Hermes commit (4523965de9e, hermes_cli/web_routers/profiles.py:760-762, :906), so a Hermes that
 * answers the list has the delete. Anything else, such as no answer, is false.
 */
export async function deleteBotsOffered(call: CallHermes): Promise<boolean> {
  const answer = await call({ method: 'GET', path: PROFILES_PATH, profile: null }).catch(() => null)
  return answer?.status === 200 && isRecord(answer.body) && Array.isArray(answer.body.profiles)
}

const CANT_DELETE: Refusal = { kind: 'unsupported', message: "This Hermes can't delete bots from Highwing." }
const BOT_GONE: Refusal = { kind: 'stale', message: 'Hermes no longer has this bot.' }
/**
 * `--serve` refusals that say the delete can't go through this Hermes: one that mints no registry ticket, and a gateway that
 * doesn't serve the bot's profile (hermes_cli/gateway_runtime_tickets.py:97-116). `unknown_profile` is a bot Hermes no longer has.
 */
const NO_REGISTRY_TICKET: ReadonlySet<string | null> = new Set(['unsupported_purpose', 'profile_not_served'])
/** FastAPI's own words for a path or a method no route takes. Hermes's 404 for a profile it doesn't have names the profile instead. */
const NO_ROUTE: ReadonlySet<string | null> = new Set(['Not Found', 'Method Not Allowed', null])

/**
 * Asks Hermes to delete `bot`. A 401 or 403 is a credential Hermes won't delete with, such as the registry ticket of the profile
 * its gateway was launched in (hermes_cli/dashboard_auth/native_http.py:142-161). With no answer, or a 5xx, Hermes may still
 * have deleted it, so the words don't say it is still there.
 */
export async function deleteBot(call: CallHermes, bot: BotId): Promise<Outcome<BotDeleted>> {
  const refuse = (refusal: Refusal): Outcome<never> => ({ ok: false, refusal })
  let answer
  try {
    answer = await call({ method: 'DELETE', path: profilePath(bot), profile: bot, ms: DELETE_BOT_MS })
  } catch (error) {
    if (error instanceof TicketRefused && NO_REGISTRY_TICKET.has(error.code)) return refuse(CANT_DELETE)
    if (error instanceof TicketRefused && error.code === 'unknown_profile') return refuse(BOT_GONE)
    return refuse({ kind: 'offline', message: `Highwing couldn't reach Hermes, so it can't tell whether ${bot} was deleted.` })
  }
  const { status, body } = answer
  const deleted = status === 200 ? parseBotDeleted(body, bot) : null
  if (deleted !== null) return { ok: true, value: deleted }
  const detail = detailOf(body)
  if (status === 401 || status === 403 || ((status === 404 || status === 405) && NO_ROUTE.has(detail))) return refuse(CANT_DELETE)
  if (status === 404) return refuse(BOT_GONE)
  if (status === 400) return refuse({ kind: 'rejected', message: detail === null ? `Hermes wouldn't delete ${bot}.` : sentence(detail.split('\n')[0] as string) })
  return refuse({ kind: 'offline', message: `Hermes didn't finish deleting ${bot}. It may be partly deleted.` })
}

export const removeToolServer = (conn: Wire, bot: BotId | null, name: string): Promise<Outcome<readonly ToolServer[]>> =>
  guarded(REMOVE_REASONS, async () => {
    const hermes = scoped(conn, bot)
    await dropServer(hermes, name).catch((error: unknown) => {
      if (!(error instanceof RpcRefusal && error.code === NO_SERVER)) throw error
    })
    return { ok: true, value: await readServers(hermes) }
  })
