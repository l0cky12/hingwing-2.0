/**
 * The bots of one Hermes, as Highwing's sidebar lists them. A bot is a Hermes profile.
 * Plain JSON data only, like `session.ts`, because these values cross Electron IPC.
 */
import type { ModelOption, SessionId } from './session'

declare const brand: unique symbol

/** The profile's own name in Hermes, not the name shown. It changes when the user renames the profile. */
export type BotId = string & { readonly [brand]: 'BotId' }

/** The tones Highwing paints an avatar with, in the order it hands them out. `styles/app.css` has one `.tone-<name>` rule for each. */
export const BOT_TONES = ['slate', 'umber', 'plum', 'olive', 'mauve'] as const
export type BotTone = typeof BOT_TONES[number]
/** `ink` belongs to the default bot alone. */
export type AvatarTone = BotTone | 'ink'

/** The shapes and colours of a drawn face, a look a bot can take as its picture. `renderer/bots/look.ts` draws them. */
export const FACE_SHAPES = ['circle', 'squircle', 'flower', 'cloud', 'sparkle', 'seal', 'blob', 'drop', 'pill', 'diamond', 'hexagon', 'triangle'] as const
export type FaceShape = typeof FACE_SHAPES[number]
export const FACE_COLOR_NAMES = ['ink', 'slate', 'teal', 'moss', 'olive', 'amber', 'coral', 'brick', 'rose', 'plum', 'umber', 'graphite'] as const
export type FaceColor = typeof FACE_COLOR_NAMES[number]

/** What Hermes says about one bot, before Highwing decides where and how to draw it. */
export interface BotFacts {
  readonly id: BotId
  /** The name shown. Never blank. */
  readonly name: string
  readonly isDefault: boolean
  /** null: Hermes puts this bot in no section. */
  readonly section: string | null
  /** The id the Bots plugin files that section under. null: the record holds none. */
  readonly sectionId: string | null
  /** One line from the bot's newest chat. null: it has no messages yet. */
  readonly preview: string | null
  /** What the bot is for, as its owner wrote it. null: nothing written. */
  readonly description: string | null
  /**
   * The bot's Bot Chat, the one a click on its row opens. null: it has none, or this socket may not
   * read it. It stays out of `Bot`, so a window learns a session only from the open chat.
   */
  readonly chat: SessionId | null
  /** Hermes holds a picture for this bot. Highwing reads it apart, with `botPicture`. */
  readonly picture: boolean
  /** The Bots plugin's own flags, which Hermes desktop's Pin to top and Hide write too. */
  readonly pinned: boolean
  readonly hidden: boolean
}

export interface Bot {
  readonly id: BotId
  readonly name: string
  readonly preview: string | null
  readonly description: string | null
  readonly tone: AvatarTone
  readonly picture: boolean
  /** A hidden bot is still listed, opened, mentioned and found by search. */
  readonly pinned: boolean
  readonly hidden: boolean
}

export interface BotSection {
  /** null: the bots in no section. That section is always the last. */
  readonly name: string | null
  /** Never empty. */
  readonly bots: readonly Bot[]
}

/**
 * Every bot once, hidden ones included: the default bot, then each section from the top. Tones are handed out in
 * Hermes's order, where no two neighbours share one, so hiding, showing, pinning or moving a bot never recolours another.
 * Filing a bot under another section changes Hermes's order, so it can.
 */
export interface Roster {
  /** Hermes's default profile, hidden or not. null when Hermes marks none. */
  readonly featured: Bot | null
  readonly sections: readonly BotSection[]
}

/** What Highwing knows about this Hermes's bots. Exactly one of these at a time, so the sidebar has one thing to draw. */
export type Bots =
  /** Asked, or about to ask. No answer yet. */
  | { readonly state: 'loading' }
  /** No answer yet and no connection to ask over. The connection banner says why. */
  | { readonly state: 'offline' }
  /** This Hermes has no `profiles.list`. It is not asked again on this connection. */
  | { readonly state: 'unsupported' }
  /** Hermes has the call and would not answer it. Asked again when sessions change. */
  | { readonly state: 'refused' }
  /**
   * The newest roster Hermes gave. It stays while the connection is down or a later ask is refused. `edition` counts
   * the rosters this connection has published, from 1, and only grows. A command that changes the roster answers the
   * edition that first holds its change, so a window knows its copy has caught up whichever of the two arrives first.
   */
  | { readonly state: 'listed'; readonly roster: Roster; readonly edition: number }

/**
 * The order the user gave this Hermes's sections and bots. Hermes holds none, so Highwing keeps it on this computer.
 * A section or a bot it doesn't name comes after the ones it names, in Hermes's order.
 */
export interface BotOrder {
  /** Section names from the top. The bots in no section stay last. */
  readonly sections: readonly string[]
  /** Bots from the top, whatever section each is in. */
  readonly bots: readonly BotId[]
}

export const HERMES_ORDER: BotOrder = { sections: [], bots: [] }

export type Side = 'before' | 'after'

export const BOT_MARKS = ['pin', 'unpin', 'hide', 'show'] as const
export type BotMark = typeof BOT_MARKS[number]
export type BotFlag = 'pinned' | 'hidden'

export const MARK_SETS: { readonly [M in BotMark]: { readonly flag: BotFlag; readonly on: boolean } } = {
  pin: { flag: 'pinned', on: true },
  unpin: { flag: 'pinned', on: false },
  hide: { flag: 'hidden', on: true },
  show: { flag: 'hidden', on: false }
}

/** The roster changed as asked: a flag or a section Hermes saved, or a new order. The window's roster holds it once `bots.edition >= edition`. */
export interface Marked {
  readonly edition: number
}

export interface BotDraft {
  readonly name: string
  readonly description: string
  /** null: Hermes's default model. */
  readonly model: ModelOption | null
  /** The bot's SOUL.md, its persona. */
  readonly persona: string
}

/** What Hermes made. `warnings`: Hermes's own words, e.g. a credential it could not mirror. The bot exists either way. */
export interface BotCreated {
  readonly bot: BotId
  readonly warnings: readonly string[]
}

/**
 * What became of a pet Hermes drew. `kept`: it is the bot's picture now. `dropped`: the bot's picture was set or removed
 * through Highwing while Hermes drew, so the pet was thrown away.
 */
export type PetDrawn = 'kept' | 'dropped'

/** What a drawn pet is drawn from. `bot`: the bot's name and description, as a new bot's pet is. `words`: what the user typed. */
export type PetIdea = { readonly from: 'bot' } | { readonly from: 'words'; readonly words: string }

/** How many pets one draw asks Hermes for, the most one `pet.generate` draws (tui_gateway/methods_session.py:1620). */
export const PETS_PER_DRAW = 4

export type PetSketchId = string & { readonly __brand: 'PetSketchId' }

/** One pet Hermes drew for a bot to take. The hub keeps its bytes under `id`, so a window keeps one by naming it and never sends a picture. */
export interface PetSketch {
  readonly id: PetSketchId
  readonly picture: string
}

/** The pet a bot takes as its picture: one Hermes's gallery lists, or one Hermes drew for it. */
export type PetPick = { readonly from: 'gallery'; readonly slug: string; readonly url: string | null } | { readonly from: 'drawn'; readonly sketch: PetSketchId }

export interface BotDetails {
  readonly bot: BotId
  /** The name shown, as the sidebar draws it. */
  readonly name: string
  readonly description: string
  readonly persona: string
  /**
   * Hermes's revision of the name, which a rename sends back so a rename made elsewhere since is refused.
   * null: a Hermes that keeps no revisions, so a rename overwrites.
   */
  readonly revision: number | null
}

/** The picture Hermes stores for a bot: a PNG, JPEG or WebP of at most this many bytes (tui_gateway/methods_profiles.py:434-442). */
export const PICTURE_MAX_BYTES = 2_000_000
export const PICTURE_RULE = 'Pick a PNG, JPEG or WebP picture of 2 MB or less.'

export type PictureType = 'image/png' | 'image/jpeg' | 'image/webp'

const MAGIC: readonly (readonly [PictureType, readonly (readonly [number, string])[]])[] = [
  ['image/png', [[0, '89504e470d0a1a0a']]],
  ['image/jpeg', [[0, 'ffd8ff']]],
  ['image/webp', [[0, '52494646'], [8, '57454250']]]
]
const hexAt = (bytes: Uint8Array, start: number, length: number) =>
  Array.from(bytes.subarray(start, start + length), byte => byte.toString(16).padStart(2, '0')).join('')

/** The picture type the bytes start with, sniffed as Hermes does (tui_gateway/methods_profiles.py:17-20). A name or a declared type is never trusted. */
export const pictureTypeOf = (bytes: Uint8Array): PictureType | null =>
  MAGIC.find(([, marks]) => marks.every(([start, hex]) => hexAt(bytes, start, hex.length / 2) === hex))?.[0] ?? null

export const GENERATED_MAX_BYTES = 8_000_000

const DATA_URL = /^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/]*={0,2})$/

/**
 * A data URL of a PNG, JPEG or WebP of 1 to `limit` bytes, typed by its first bytes rather than the type it declares, or null
 * for anything else. Only the first bytes are decoded, so a large picture is cheap to check.
 */
export function pictureDataUrlOf(raw: unknown, limit: number): string | null {
  const base64 = typeof raw === 'string' ? DATA_URL.exec(raw)?.[1] : undefined
  if (base64 === undefined || base64.length % 4 !== 0) return null
  const size = (base64.length / 4) * 3 - (base64.length - base64.replace(/=+$/, '').length)
  if (size === 0 || size > limit) return null
  const type = pictureTypeOf(Uint8Array.from(atob(base64.slice(0, 16)), char => char.charCodeAt(0)))
  return type && `data:${type};base64,${base64}`
}

/**
 * A slug Hermes's `_safe_slug` keeps as it is (agent/pet/store.py:93-96): one path segment with no separator, `.` or `..`.
 * `pet.thumb` names its cache file `pets/.thumbs/<slug>.png` from the slug unchecked (agent/pet/store.py:68-70, :233), so any
 * other slug could read or write a file outside that folder. On a Windows Hermes a colon starts a drive (`D:x`) or names a
 * file's stream, so it is refused too.
 */
export const isPetSlug = (slug: string): boolean => slug !== '' && slug === slug.trim() && slug !== '.' && slug !== '..' && !/[/\\:]/.test(slug)

/** A pet Hermes lists, whose idle frame a new bot can take as its picture. `url`: where Hermes fetches its sprites, or null for one Hermes holds. */
export interface PetChoice {
  readonly slug: string
  readonly name: string
  readonly url: string | null
}

/** Only the fields the user changed. */
export interface BotEdit {
  readonly name?: string
  readonly description?: string
  readonly persona?: string
}

/** Hermes's profile routes (hermes_cli/web_routers/profiles.py:760-762, :906-924). The socket has no call that deletes a profile. */
export const PROFILES_PATH = '/api/profiles'
export const profilePath = (bot: BotId): string => `${PROFILES_PATH}/${encodeURIComponent(bot)}`
/** The route answers only once Hermes has disabled the bot's service, waited up to 10 s for its gateway to stop, and removed its folder (hermes_cli/profiles.py:1699). */
export const DELETE_BOT_MS = 60_000

/**
 * Hermes deleted the bot's folder. `retry`: the command Hermes names when it could not finish clearing the bot's session and
 * routing identity, to run on its machine. null: nothing is left to do.
 */
export interface BotDeleted {
  readonly bot: BotId
  readonly retry: string | null
}

/** The 200 body of `DELETE /api/profiles/{name}` (hermes_cli/web_routers/profiles.py:920-924), or null for any other. */
export function parseBotDeleted(raw: unknown, bot: BotId): BotDeleted | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { ok, settlement_pending: pending, retry_command: command } = raw as { readonly ok?: unknown; readonly settlement_pending?: unknown; readonly retry_command?: unknown }
  if (ok !== true) return null
  return { bot, retry: pending === true && typeof command === 'string' && command.trim() !== '' ? command.trim() : null }
}

/** The id Hermes gives a typed name: trimmed and lowercased, `default` in any case (hermes_cli/profiles.py:370-396). */
export const canonicalBotId = (name: string): BotId => name.trim().toLowerCase() as BotId

const shown = ({ id, name, preview, description, picture, pinned, hidden }: BotFacts, tone: AvatarTone): Bot => ({ id, name, preview, description, tone, picture, pinned, hidden })

export const shownUnasked = (bot: Bot): boolean => !bot.hidden

/** Every bot of a roster, hidden ones included, in the roster's order. */
export const botsIn = ({ featured, sections }: Roster): readonly Bot[] => [...(featured === null ? [] : [featured]), ...sections.flatMap(section => section.bots)]

/** The bot of the socket's own profile: the roster's default bot. null while no roster names one. */
export const homeBotOf = (bots: Bots): BotId | null => (bots.state === 'listed' ? bots.roster.featured?.id ?? null : null)

const ranked = <T, K>(items: readonly T[], keyOf: (item: T) => K, order: readonly K[]): readonly T[] => {
  const rank = new Map(order.map((key, at) => [key, at]))
  const of = (item: T) => rank.get(keyOf(item)) ?? order.length
  return [...items].sort((a, b) => of(a) - of(b))
}

/** Only the first default bot is featured. */
export function rosterOf(facts: readonly BotFacts[], order: BotOrder = HERMES_ORDER): Roster {
  const featured = facts.find(bot => bot.isDefault) ?? null
  const rest = facts.filter(bot => bot !== featured)
  const names = [...new Set(rest.map(bot => bot.section))].sort((a, b) => Number(a === null) - Number(b === null))
  const filed = names.flatMap(name => rest.filter(bot => bot.section === name))
  const bots = filed.map((bot, at) => shown(bot, BOT_TONES[at % BOT_TONES.length] as BotTone))
  const sections = names.map(name => ({ name, bots: ranked(bots.filter((_, at) => filed[at]?.section === name), bot => bot.id, order.bots) }))
  return {
    featured: featured === null ? null : shown(featured, 'ink'),
    sections: [...ranked(sections.filter(section => section.name !== null), section => section.name, order.sections), ...sections.filter(section => section.name === null)]
  }
}

const placed = <K>(shown: readonly K[], moved: K, beside: K, side: Side): readonly K[] | null => {
  const rest = shown.filter(key => key !== moved)
  const at = rest.indexOf(beside) + (side === 'after' ? 1 : 0)
  return rest.length === shown.length || !rest.includes(beside) ? null : [...rest.slice(0, at), moved, ...rest.slice(at)]
}

/**
 * The order with `bot` just before or after `beside`. It names every bot the roster lists, as drawn, so a bot Hermes
 * adds later comes after them. null: the roster lists no such two bots.
 */
export function botPlaced(roster: Roster, order: BotOrder, bot: BotId, beside: BotId, side: Side): BotOrder | null {
  const bots = placed(roster.sections.flatMap(section => section.bots.map(held => held.id)), bot, beside, side)
  return bots && { ...order, bots }
}

/** As `botPlaced`, for a section among the named sections. */
export function sectionPlaced(roster: Roster, order: BotOrder, section: string, beside: string, side: Side): BotOrder | null {
  const sections = placed(roster.sections.flatMap(held => (held.name === null ? [] : [held.name])), section, beside, side)
  return sections && { ...order, sections }
}

/**
 * The order once a section takes a new name, so it keeps its place, or once it is deleted, for `to` null, so a later
 * section of that name starts where a new one does. A section joining one that has a place takes that place.
 */
export function sectionRenamed(order: BotOrder, from: string, to: string | null): BotOrder {
  if (!order.sections.includes(from)) return order
  const joins = to === null || order.sections.includes(to)
  return { ...order, sections: joins ? order.sections.filter(name => name !== from) : order.sections.map(name => (name === from ? to : name)) }
}
