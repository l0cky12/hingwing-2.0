import {
  APPROVAL_MODES, BOT_MARKS, BOT_TEMPLATES, BOT_TONES, EFFORTS, EXPORT_FORMATS, GROUP_NAME_MAX, GROUP_SIZE, isGroupId, isManagerName, isPetSlug, onThisComputer, PICK_MODES, PICTURE_MAX_BYTES, pictureDataUrlOf, PLAIN_CONTROLS, ROUTINE_ACTIONS, SCHEDULE_MAX, targetOf,
  type About, type AdmissionId, type AvatarTone, type Attachment, type AttachmentId, type BotDraft, type BotEdit, type BotId, type BotMark, type BotMemory, type Bots, type BranchId, type BusyMode, type ChatRef,
  type CheckpointId, type CommandRules, type CheckStep, type Command, type CommandOutcome, type Edited, type ControlAction, type GroupChat, type GroupDraft, type GroupId, type Groups, type Header, type HelperId, type Item, type Link, type ModelOption, type PetIdea, type PetPick, type PetSketchId,
  type BotStatuses, type CatalogPlugin, type LibraryItemId, type LibraryRead, type OpenChat, type OpenTurn, type ProcessId, type PromptId, type PromptReply, type QueuedAction, type Quote, type Recording, type RelayDesk, type RequestId, type RequestReply,
  type PickMode, type RestoreScope, type ResultOf, type RoutineEdit, type RoutineId, type ScreenAsk, type ScreenUse, type ScreenView, type Server, type ServerId, type ServerSetup, type Session, type SessionId, type SettledTurn, type SetupFailure, type Sidebar, type SkillLibrary, type SlashCatalog, type RoutineRun, type Target, type RuleEdit, type TaskBoard, type TaskChat, type Timed, type TurnId, type Unstarted
} from '@highwing/hermes/domain'
import { isAppearance, type Appearance } from './appearance'
import type { Intro } from './intro'

/**
 * The connection a window is talking through. A new `epoch` means a new connection, so a window drops what it held from the old one.
 * `target` is the way in the connection uses now, and until its first dial connects, the server's first way. A dial that lands on
 * another way of the same server changes `target` and keeps the `epoch`.
 */
export interface Live { readonly server: ServerId; readonly target: Target; readonly epoch: number }

/** What a passed check does with its target: swaps the current server for it, adds it as another server, or adds it as another way in to the current server. */
export type Into = 'replace' | 'addServer' | 'addWay'
const INTOS: readonly Into[] = ['replace', 'addServer', 'addWay']

/** The saved servers as Settings lists them. `current` is null before the first is saved, and in a fixture run. `times`: how long each way of the current server took when it was last timed. */
export interface ServerBook { readonly list: readonly Server[]; readonly current: ServerId | null; readonly times: readonly Timed[] }
export const NO_SERVERS: ServerBook = { list: [], current: null, times: [] }

/**
 * Which screen a window shows, and what that screen needs. Owned by Electron main. `live` is the
 * connection the chat keeps while the setup screen is open, or null before the first one is saved.
 */
export type Setup =
  | { readonly at: 'chat'; readonly live: Live }
  | { readonly at: 'form'; readonly live: Live | null; readonly notice: 'unreadable' | 'newer' | null }
  | { readonly at: 'checking'; readonly live: Live | null; readonly target: Target; readonly into: Into; readonly step: CheckStep }
  | { readonly at: 'failed'; readonly live: Live | null; readonly target: Target; readonly into: Into; readonly failure: SetupFailure }
  /** A check passed, or the user picked another server, and `live` is the connection to it. `from`: `first-run` when nothing was live before, which shows the first run's Saved screen, or `settings`, which keeps Settings open. `into`: what the check did, and `replace` after a pick. */
  | { readonly at: 'saved'; readonly live: Live; readonly from: 'first-run' | 'settings'; readonly into: Into }
  /** `HIGHWING_FIXTURE` plays a recorded gateway. There is nothing to set up. */
  | { readonly at: 'pinned' }

/** The epoch of the connection `setup` keeps the chat on. 0 when it keeps none, as on a first run or in a fixture run. */
export const epochOf = (setup: Setup): number => (setup.at === 'pinned' || setup.live === null ? 0 : setup.live.epoch)

export const isLocal = (setup: Setup): boolean => setup.at === 'pinned' || (setup.live !== null && onThisComputer(setup.live.target))
/** Main's answer to a command the screen it is on has no use for, such as an open while a new connection is saved. Nothing went to Hermes. */
export const NOT_NOW: CommandOutcome<never> = { ok: false, refusal: { kind: 'rejected', message: "Highwing can't do that from this screen." } }
/** Main's answer to a chat command a window sent for a connection that is no longer live. Nothing went to Hermes. */
export const OTHER_CONNECTION: CommandOutcome<never> = { ok: false, refusal: { kind: 'stale', message: "Highwing switched to another Hermes, so it didn't send that." } }

/** Whether `setup` is Settings: opened from a chat, shown in the chat's place beside the sidebar. First run and its Saved screen show no chat. */
export const showsSettings = (setup: Setup): boolean =>
  setup.at !== 'chat' && setup.at !== 'pinned' && setup.live !== null && !(setup.at === 'saved' && setup.from === 'first-run')

export type SetupCommand =
  /** Check a target and, when it passes, save it as `into` says. `replace` and `addServer` then connect to it. `addWay` keeps the connection. */
  | { readonly do: 'checkTarget'; readonly target: Target; readonly into: Into }
  /** Connect to another saved server. Settings then shows it as a passed check does. Refused while a check runs. */
  | { readonly do: 'useServer'; readonly server: ServerId }
  /** Reorder or cut down the ways in to the current server, and set its pick. The connection stays, and picks again. Refused while a check runs. */
  | { readonly do: 'arrangeWays'; readonly ways: readonly Target[]; readonly pick: PickMode }
  /** Forget a saved server other than the current one. Refused while a check runs. */
  | { readonly do: 'removeServer'; readonly server: ServerId }
  /** Open Settings over the chat. */
  | { readonly do: 'editTarget' }
  /** Leave setup for the chat on the live connection, aborting any running check. Close, Esc and Open chat send it, and main applies it before an open from Settings. With no live connection it is a first run's Stop waiting, which ends the wait for a sign-in as a failure. Refused while the check writes its target to disk. */
  | { readonly do: 'keepTarget' }
  /** Abort the running check, or drop the failed one, and stay in Settings on the form. Cancel sends it. Refused while the check writes its target to disk. */
  | { readonly do: 'stopCheck' }

const SETUP_VERBS: { readonly [K in SetupCommand['do']]: true } = { checkTarget: true, useServer: true, arrangeWays: true, removeServer: true, editTarget: true, keepTarget: true, stopCheck: true }
export const isSetupCommand = (command: AppCommand): command is SetupCommand => Object.hasOwn(SETUP_VERBS, command.do)

/** How a page main draws in its own view is doing. `failed` hides the view, so the window shows the reason in its place. */
export type PageLoad = { readonly at: 'loading' } | { readonly at: 'shown' } | { readonly at: 'failed'; readonly reason: string }

/** A CSV file's records. The first is the header. `rows` is the first few after it, and `total` counts all of them. */
export interface Table { readonly header: readonly string[]; readonly rows: readonly (readonly string[])[]; readonly total: number }

/** What the pane shows. One kind per body the window draws. */
export type PreviewContent = { readonly kind: 'page'; readonly load: PageLoad } | { readonly kind: 'table'; readonly table: Table }

/**
 * The pane beside the chat. Owned by Electron main, one per window, and kept across chats.
 * `address` is the web URL or the absolute path shown. `title` is Hermes's label, else the page's own title, else the address
 * or the file's name. `file`: a file on this computer, which the user's own program can open. `page`: the chat that asked
 * for the page and the path as it named it, such as a card's path, which Hermes may name relative to its folder. null for
 * a request no chat made, a table, or once the view has gone to another page.
 */
export type Preview =
  | { readonly state: 'closed' }
  | { readonly state: 'open'; readonly layout: PaneLayout; readonly title: string; readonly page: { readonly session: SessionId; readonly path: string } | null; readonly address: string; readonly file: boolean; readonly content: PreviewContent }

/** `beside`: the pane shares the window with the chat. `page`: a page the bot made fills the window, with the chat in a panel at its side. */
export type PaneLayout = 'beside' | 'page'

export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

export type PreviewCommand =
  | { readonly do: 'preview'; readonly url: string }
  | { readonly do: 'browse'; readonly url: string }
  | { readonly do: 'reloadPreview' }
  | { readonly do: 'closePreview' }
  | { readonly do: 'openPreview' }
  /** Where the page's body sits in the window, in CSS pixels. null: nowhere to draw it, so main hides the page. */
  | { readonly do: 'placePreview'; readonly rect: Rect | null }

const PREVIEW_VERBS: { readonly [K in PreviewCommand['do']]: true } = { preview: true, browse: true, reloadPreview: true, closePreview: true, openPreview: true, placePreview: true }
export const isPreviewCommand = (command: AppCommand): command is PreviewCommand => Object.hasOwn(PREVIEW_VERBS, command.do)

/** Which column sits left of the chat: the bots, or the open bot's chats in the bots' place. Owned by Electron main and kept on disk. */
export type Mode = 'bots' | 'chats'
export type ModeCommand = { readonly do: 'setMode'; readonly mode: Mode }
export const isMode = (raw: unknown): raw is Mode => raw === 'bots' || raw === 'chats'

/** Which palette the window draws: the desktop's light or dark setting, or one the user fixed. Owned by Electron main and kept on disk. */
export type Theme = 'system' | 'light' | 'dark'
export type ThemeCommand = { readonly do: 'setTheme'; readonly theme: Theme }
export const isTheme = (raw: unknown): raw is Theme => raw === 'system' || raw === 'light' || raw === 'dark'

/** The color that tints the open chat: the open bot's own, or one the user fixed. Owned by Electron main and kept on disk. */
export type Accent = 'bot' | AvatarTone
export type AccentCommand = { readonly do: 'setAccent'; readonly accent: Accent }
export const isAccent = (raw: unknown): raw is Accent => raw === 'bot' || raw === 'ink' || BOT_TONES.some(tone => tone === raw)

/** How the bots column draws each bot: with its name and last message, or as its face alone. Owned by Electron main and kept on disk. */
export type SidebarWidth = 'full' | 'compact'
export type SidebarWidthCommand = { readonly do: 'setSidebarWidth'; readonly width: SidebarWidth }
export const isSidebarWidth = (raw: unknown): raw is SidebarWidth => raw === 'full' || raw === 'compact'

/** What closing the window does. `quit` ends Highwing. `stay` leaves it in the tray. Owned by Electron main and kept on disk. */
export type OnClose = 'quit' | 'stay'
export type OnCloseCommand = { readonly do: 'setOnClose'; readonly onClose: OnClose }
export const isOnClose = (raw: unknown): raw is OnClose => raw === 'quit' || raw === 'stay'

/** Which key sends from the composer: Enter, or Ctrl+Enter (Cmd+Enter on macOS) with Enter adding a line. Owned by Electron main and kept on disk. */
export type SendKey = 'enter' | 'modEnter'
export type SendKeyCommand = { readonly do: 'setSendKey'; readonly sendKey: SendKey }
export const isSendKey = (raw: unknown): raw is SendKey => raw === 'enter' || raw === 'modEnter'

export type ShowWork = 'replies' | 'actions' | 'all'
export type ShowWorkCommand = { readonly do: 'setShowWork'; readonly showWork: ShowWork }
export const isShowWork = (raw: unknown): raw is ShowWork => raw === 'replies' || raw === 'actions' || raw === 'all'

/** Whether Chromium checks spelling in every window. Owned by Electron main and kept on disk. */
export type SpellCheckCommand = { readonly do: 'setSpellCheck'; readonly spellCheck: boolean }

/** Whether resting on a reply's link asks its site for a preview. Owned by Electron main and kept on disk. Off: main fetches nothing for a link. */
export type LinkPreviewsCommand = { readonly do: 'setLinkPreviews'; readonly linkPreviews: boolean }
/** Whether the screen view opens by itself when the open chat's bot starts using its screen. Off until the user turns it on. Owned by Electron main and kept on disk. */
export type FollowScreenCommand = { readonly do: 'setFollowScreen'; readonly followScreen: boolean }

/**
 * Quick entry: a small box over any app that sends a task to a bot. `shortcut` is an Electron accelerator Highwing registers with
 * the desktop, as `CommandOrControl+Shift+Space`. null: none, so only the `highwing --quick` command opens the box. Owned by Electron
 * main and kept on disk.
 */
export interface QuickEntry { readonly on: boolean; readonly shortcut: string | null }
/** Whether the desktop took the shortcut. `none`: quick entry is off or has no shortcut. `refused`: another app holds it, or the desktop lets no app set one. */
export type ShortcutHold = 'none' | 'held' | 'refused'
/** What Settings shows: the choice, whether the shortcut took, and the command a person can bind to a key instead. */
export interface QuickEntryShown extends QuickEntry { readonly hold: ShortcutHold; readonly command: string }
export type QuickEntryCommand = { readonly do: 'setQuickEntry'; readonly quickEntry: QuickEntry }
export const QUICK_ENTRY_KEYS = /^(?:(?:CommandOrControl|Control|Alt|Shift|Super)\+){0,4}(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete)$/
/** A chord a desktop can hold for the whole system: a modifier other than Shift, or a function key. */
export const isAccelerator = (raw: unknown): raw is string =>
  typeof raw === 'string' && QUICK_ENTRY_KEYS.test(raw) && new Set(raw.split('+')).size === raw.split('+').length
  && (/^F\d+$/.test(raw.split('+').at(-1) ?? '') || /(?:CommandOrControl|Control|Alt|Super)\+/.test(raw))
export const isQuickEntry = (raw: unknown): raw is QuickEntry =>
  isObject(raw) && Object.keys(raw).length === 2 && typeof raw.on === 'boolean' && (raw.shortcut === null || isAccelerator(raw.shortcut))
/** What the quick entry window tells main. `sent`: a task started a chat from this draft, so main closes the box and offers that chat. */
export type QuickEntryEvent = { readonly do: 'hide' } | { readonly do: 'sent'; readonly bot: BotId; readonly draftId: string }
export function quickEntryEventOf(raw: unknown): QuickEntryEvent | null {
  if (!isObject(raw)) return null
  if (raw.do === 'hide') return { do: 'hide' }
  const bot = botIdOf(raw.bot)
  return raw.do === 'sent' && bot !== null && filled(raw.draftId) ? { do: 'sent', bot, draftId: raw.draftId } : null
}
/** The query the quick entry window loads with. */
export const QUICK_QUERY = { quick: '1' } as const
export const isQuickEntryWindow = (search: string): boolean => new URLSearchParams(search).get('quick') === '1'

/** Whether Highwing asks GitHub, at launch and every few hours, if a newer release is out. On until the user turns it off. Owned by Electron main and kept on disk. */
export type UpdateCheckCommand = { readonly do: 'setUpdateCheck'; readonly updateCheck: boolean }
/** Asks again now, whether or not the last answer is old. Does nothing while the switch is off. */
export type CheckUpdateCommand = { readonly do: 'checkUpdate' }
/** Quits now, installs the downloaded release and starts Highwing again. Refused unless the check is `ready`. */
export type InstallUpdateCommand = { readonly do: 'installUpdate' }

/** A newer release: its version, its notes as Markdown and its page. */
export interface Release { readonly version: string; readonly notes: string; readonly url: string }
/**
 * What the last look for a newer release found. On the installer way, Highwing downloads an `available` release itself,
 * `ready` is that release downloaded and installing when Highwing quits, and `download` is a download that failed.
 */
export type UpdateCheck =
  | { readonly state: 'off' }
  | { readonly state: 'checking' }
  | { readonly state: 'current' }
  | ({ readonly state: 'available' } & Release)
  | ({ readonly state: 'ready' } & Release)
  | { readonly state: 'failed'; readonly problem: 'offline' | 'rate-limited' | 'unreadable' | 'download' }
/** How this build gets a new version: the user runs pacman, or Highwing downloads and runs the Windows installer. */
export type UpdateWay = 'pacman' | 'installer'
/** The `update` topic: the version running now, which Settings shows even before Hermes is connected, how it updates, and the last check. */
export interface UpdateStatus { readonly running: string; readonly way: UpdateWay; readonly check: UpdateCheck }

/** The chats the user snoozed, each to the time it comes back, in epoch ms. Owned by Electron main and kept on disk. */
export type Snoozes = { readonly [id: SessionId]: number }
/** `until` null wakes the chat. */
export type SnoozeCommand = { readonly do: 'snooze'; readonly sessionId: SessionId; readonly until: number | null }
const isTime = (raw: unknown): raw is number => Number.isSafeInteger(raw) && (raw as number) > 0
export const isSnoozes = (raw: unknown): raw is Snoozes => isObject(raw) && Object.entries(raw).every(([id, until]) => id.trim() !== '' && isTime(until))

/** Each event a desktop alert can be about. */
export const NOTICE_KINDS = ['approval', 'input', 'reply', 'failed', 'process', 'job', 'credits'] as const
export type NoticeKind = typeof NOTICE_KINDS[number]
/** `enabled`: the master switch; off silences every desktop alert. `toasts`: in-app toasts, independent of desktop alerts. */
export const NOTICE_SWITCHES = ['enabled', 'toasts', ...NOTICE_KINDS] as const
export type NoticeSwitch = typeof NOTICE_SWITCHES[number]
/** Which notifications main shows. Owned by Electron main and kept on disk. */
export type Notices = { readonly [K in NoticeSwitch]: boolean }
export type NoticeCommand =
  | { readonly do: 'setNotice'; readonly kind: NoticeSwitch; readonly on: boolean }
  /** One desktop alert now, whatever the switches say, so the user can see what their desktop lets through. */
  | { readonly do: 'testNotice' }
  | { readonly do: 'dismissToast'; readonly id: number }
  /** A view the window draws, such as Tasks or a pane that fills a narrow window, hides the shown chat. */
  | { readonly do: 'coverChat'; readonly covered: boolean }
export const isNoticeSwitch = (raw: unknown): raw is NoticeSwitch => NOTICE_SWITCHES.includes(raw as NoticeSwitch)
export const isNotices = (raw: unknown): raw is Notices =>
  isObject(raw) && Object.keys(raw).length === NOTICE_SWITCHES.length && NOTICE_SWITCHES.every(kind => typeof raw[kind] === 'boolean')

/** A notification inside the window, shown while it has focus. `opens`: the chat a click opens, or null for one Hermes names none for. */
export interface Toast { readonly id: number; readonly title: string; readonly body: string; readonly opens: SessionId | null }

/** The completion sounds. Highwing makes each itself, so none is a file. */
export const CUES = ['chime', 'bell', 'blip'] as const
export type Cue = typeof CUES[number]
/** `muted` silences the completion cue and the sound of desktop alerts. Previews still play. Owned by Electron main and kept on disk. */
export interface Sounds { readonly muted: boolean; readonly cue: Cue }
/** Names only what changed, so a pick never carries back a value the window had not heard was changed. */
export type SoundsCommand = { readonly do: 'setSounds'; readonly sounds: Partial<Sounds> }
export const isCue = (raw: unknown): raw is Cue => CUES.includes(raw as Cue)
export const isSounds = (raw: unknown): raw is Sounds =>
  isObject(raw) && Object.keys(raw).length === 2 && typeof raw.muted === 'boolean' && isCue(raw.cue)
const isSoundsChange = (raw: unknown): raw is Partial<Sounds> =>
  isObject(raw) && Object.keys(raw).length > 0 && Object.keys(raw).every(key => key === 'muted' || key === 'cue')
  && (raw.muted === undefined || typeof raw.muted === 'boolean') && (raw.cue === undefined || isCue(raw.cue))

export const SHORTCUT_IDS = [
  'palette', 'newChat', 'details', 'find', 'sheet', 'bot', 'previousBot', 'nextBot', 'cycleBot', 'cycleBotBack', 'back', 'forward', 'focusComposer',
  'addSelection', 'newGroup', 'settings', 'apps', 'tasks', 'compactSidebar', 'send', 'dictate', 'zoomIn', 'zoomOut', 'zoomReset'
] as const
export type ShortcutId = typeof SHORTCUT_IDS[number]
/** `command` is Ctrl on Linux and Windows and Cmd on macOS. `ctrl` is Ctrl everywhere. `ctrlAlt` is Ctrl and Alt together. */
export const MODS = ['command', 'ctrl', 'alt', 'ctrlAlt'] as const
export type Mod = typeof MODS[number]
/** A chord a person recorded. `key` is a `KeyboardEvent.key`, letters in lowercase. For `bot` only `mod` and `shift` count, and the digits stay 1 to 9. */
export interface Binding { readonly mod: Mod; readonly shift: boolean; readonly key: string }
/** The shortcuts a person changed. A missing id keeps its default. null: no keys, since another shortcut took them. Owned by Electron main and kept on disk. */
export type KeyBindings = { readonly [I in ShortcutId]?: Binding | null }
/** Carries the whole next map, which the window works out against the table it shows. */
export type KeyBindingsCommand = { readonly do: 'setKeyBindings'; readonly keyBindings: KeyBindings }
const KEY_MAX = 32
const isBinding = (raw: unknown): raw is Binding =>
  isObject(raw) && Object.keys(raw).length === 3 && MODS.includes(raw.mod as Mod) && typeof raw.shift === 'boolean' && text(raw.key) && raw.key !== '' && raw.key.length <= KEY_MAX
const isKeyBinding = ([id, binding]: readonly [string, unknown]) => SHORTCUT_IDS.includes(id as ShortcutId) && (binding === null || isBinding(binding))
export const isKeyBindings = (raw: unknown): raw is KeyBindings => isObject(raw) && Object.entries(raw).every(isKeyBinding)
/** The bindings of a file a later Highwing may have written, kept but for the shortcuts this one lacks. */
export const knownKeyBindings = (raw: unknown): KeyBindings | null => (isObject(raw) ? Object.fromEntries(Object.entries(raw).filter(isKeyBinding)) : null)

export type AppearanceCommand = { readonly do: 'setAppearance'; readonly appearance: Appearance }

export type IntroCommand = { readonly do: 'examples' } | { readonly do: 'done' }

/** Hermes's public plugin catalog, which main reads from the web and keeps for a while. It needs no connection to Hermes. */
export type PluginCatalogCommand = { readonly do: 'pluginCatalog' }

export type IconType = ImageType | 'image/x-icon'

/**
 * What a link's preview says. `off`: link previews are off, so main asked nothing and the window draws nothing. `failed`:
 * the window draws the plain URL. `page`: `title` and `site` are the page's own words. `host` is where the link landed after
 * its redirects, which the page does not choose, so the card always draws it beside whatever the page calls itself.
 */
export type LinkPreview =
  | { readonly s: 'off' }
  | { readonly s: 'failed' }
  | {
    readonly s: 'page'
    readonly title: string | null
    readonly site: string | null
    readonly host: string
    readonly icon: { readonly type: IconType; readonly bytes: Uint8Array } | null
  }

export const LINK_URL_MAX = 2048

/** Asks main for the preview of a reply's link. Like `pluginCatalog`, it needs no connection to Hermes. */
export type LinkPreviewCommand = { readonly do: 'linkPreview'; readonly url: string }

/**
 * A bot's Library, which main reads and keeps. A window names an item only by the id main gave it, so main acts on no path
 * or address a window sent. `step`: how far back through the bot's chats, from 0.
 */
export type LibraryCommand =
  | { readonly do: 'readLibrary'; readonly bot: BotId; readonly step: number }
  | { readonly do: 'previewLibraryItem'; readonly bot: BotId; readonly id: LibraryItemId }
  /** Saves a file of the Hermes machine on this computer. Answers where it went, or null when the user cancelled. */
  | { readonly do: 'saveLibraryItem'; readonly bot: BotId; readonly id: LibraryItemId }

const LIBRARY_VERBS: { readonly [K in LibraryCommand['do']]: true } = { readLibrary: true, previewLibraryItem: true, saveLibraryItem: true }
export const isLibraryCommand = (command: AppCommand): command is LibraryCommand => Object.hasOwn(LIBRARY_VERBS, command.do)

/** A chat shown in a window of its own, beside the main window. It stays that chat whatever the main window opens. */
export interface PoppedChat { readonly sessionId: SessionId; readonly bot: BotId | null }
/** Opens the chat in its own window, or brings forward the window it already has. */
export type PopOutCommand = { readonly do: 'popOut' } & PoppedChat

export type AppCommand = Command | SetupCommand | PreviewCommand | PopOutCommand | ModeCommand | ThemeCommand | AccentCommand | SidebarWidthCommand | SendKeyCommand | ShowWorkCommand | SpellCheckCommand | FollowScreenCommand | QuickEntryCommand | UpdateCheckCommand | CheckUpdateCommand | InstallUpdateCommand | SnoozeCommand | NoticeCommand | SoundsCommand | KeyBindingsCommand | OnCloseCommand | AppearanceCommand | IntroCommand | PluginCatalogCommand | LinkPreviewCommand | LinkPreviewsCommand | LibraryCommand
export type WindowCommand = Exclude<AppCommand, { readonly do: 'setBotPicture' | 'refreshBots' | 'readMade' }>
export type HubResult<C extends AppCommand> = C extends Command ? ResultOf<C> : void
export type AppResult<C extends AppCommand> =
  C extends { do: 'export' | 'saveLibraryItem' } ? string | null
  : C extends PluginCatalogCommand ? readonly CatalogPlugin[]
  : C extends LinkPreviewCommand ? LinkPreview
  : C extends { do: 'readLibrary' } ? LibraryRead
  : HubResult<C>

/** Every topic and what it carries. Each has one value per connection, except `preview`, `mode`, `theme`, `accent`, `sidebarWidth`, `sendKey`, `showWork`, `spellCheck`, `linkPreviews`, `followScreen`, `quickEntry`, `update`, `snoozes`, `notices`, `sounds`, `toasts`, `cue`, `keyBindings`, `onClose`, `appearance` and `intro`, which belong to the window. */
export interface AppTopics {
  readonly setup: Setup
  readonly servers: ServerBook
  readonly link: Link
  readonly about: About
  readonly sidebar: Sidebar
  readonly slash: SlashCatalog
  readonly bots: Bots
  /** Which chat the window shows. A window keeps no copy of its own choice: it asks with `open` and draws this. */
  readonly open: OpenChat
  /** Whether Hermes can hand a message to another bot, and the messages handed over from each chat. */
  readonly relay: RelayDesk
  /** The group chats, who is answering in each, whether this Hermes can make one, and the bots it would seat. */
  readonly groups: Groups
  /** The group chat `open` shows, or null while it shows anything else. */
  readonly groupChat: GroupChat | null
  /** Per bot: whether it is working or waiting on the user, whether it holds a reply not yet seen, and whether it is muted. */
  readonly activity: BotStatuses
  /** The screen of the open chat's bot, or null while a group chat is open. */
  readonly screen: ScreenView | null
  /** The sudo password Hermes waits for to install a screen's programs, or null while it waits for none. It belongs to no chat. */
  readonly screenAsk: ScreenAsk | null
  /** The newest live start of a screen tool by the open chat's bot. A window may open the screen when `count` rises. */
  readonly screenUse: ScreenUse
  /** The skills of the bot `open` shows. Hermes is asked only while a window watches it. */
  readonly skills: SkillLibrary
  /** Goes up whenever a bot's routines may have moved. A window showing routines asks for them again. */
  readonly routines: number
  readonly preview: Preview
  readonly mode: Mode
  readonly theme: Theme
  readonly accent: Accent
  readonly sidebarWidth: SidebarWidth
  readonly sendKey: SendKey
  readonly showWork: ShowWork
  readonly spellCheck: boolean
  readonly linkPreviews: boolean
  readonly followScreen: boolean
  readonly quickEntry: QuickEntryShown
  readonly update: UpdateStatus
  readonly snoozes: Snoozes
  readonly notices: Notices
  readonly sounds: Sounds
  /** The toasts on screen, oldest first. Main adds each and drops it after a few seconds. */
  readonly toasts: readonly Toast[]
  /** Goes up each time a turn finishes with sounds on. A window plays the completion cue when it rises. */
  readonly cue: number
  readonly keyBindings: KeyBindings
  readonly onClose: OnClose
  readonly appearance: Appearance
  readonly intro: Intro
}
export type AppTopic = keyof AppTopics

const APP_TOPICS: { readonly [T in AppTopic]: true } = { setup: true, servers: true, link: true, about: true, sidebar: true, slash: true, bots: true, open: true, relay: true, groups: true, groupChat: true, routines: true, activity: true, screen: true, screenAsk: true, screenUse: true, skills: true, preview: true, mode: true, theme: true, accent: true, sidebarWidth: true, sendKey: true, showWork: true, spellCheck: true, linkPreviews: true, followScreen: true, quickEntry: true, update: true, snoozes: true, notices: true, sounds: true, toasts: true, cue: true, keyBindings: true, onClose: true, appearance: true, intro: true }

export const isAppTopic = (raw: unknown): raw is AppTopic => typeof raw === 'string' && Object.hasOwn(APP_TOPICS, raw)

export type Topic = AppTopic | `session:${SessionId}`
export type TopicValue<T extends Topic> = T extends AppTopic ? AppTopics[T] : Session

export interface Tail<T> { readonly from: number; readonly items: readonly T[] }

type Running = Extract<Session['run'], { state: 'running' }>
export interface SessionPatch {
  readonly changed: Partial<Omit<Session, 'history' | 'run'>>
  readonly history: Tail<SettledTurn>
  readonly run:
    | { readonly state: 'idle' }
    | { readonly state: 'running'; readonly head: Omit<Running, 'turn'>; readonly turn: Omit<OpenTurn, 'items'>; readonly items: Tail<Item> }
}

export type Push<T extends Topic = Topic> =
  | { readonly topic: T; readonly rev: number; readonly full: TopicValue<T> }
  | (T extends `session:${string}` ? { readonly topic: T; readonly rev: number; readonly patch: SessionPatch } : never)

/** `preview` shows the file in the pane beside the chat. `page` shows it filling the window, with the chat at its side. */
export type FileAction = 'open' | 'show' | 'preview' | 'page'
export interface FileRequest { readonly action: FileAction; readonly sessionId: SessionId; readonly path: string }
export type FileOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: 'refused' | 'missing' | 'failed' }

/** An HTML file a step of the session wrote, to draw in the thread. */
export interface InlinePageRequest { readonly sessionId: SessionId; readonly path: string }
/** `url`: where the thread's frame loads the page, good for that one version. `reason`: plain words for why it can't. */
export type InlinePageOutcome = { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string }
export const PAGE_REFUSED: InlinePageOutcome = { ok: false, reason: "Highwing couldn't show this page." }

export type ImageRequest =
  | { readonly kind: 'web'; readonly url: string }
  | { readonly kind: 'tool'; readonly sessionId: SessionId; readonly path: string }
  /** A file a reply's `MEDIA:` line names. */
  | { readonly kind: 'media'; readonly sessionId: SessionId; readonly path: string }
  /** An image attached to a message, while Highwing holds it. */
  | { readonly kind: 'attachment'; readonly id: AttachmentId }
export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif'
/** Every refusal looks the same to the window: the loader says nothing about why. */
export type ImageOutcome = { readonly ok: true; readonly type: ImageType; readonly bytes: Uint8Array } | { readonly ok: false }
/** A picture the window asks main to keep. Main reads the type from `bytes` and makes `name` only a name. */
export interface ImageFile { readonly name: string; readonly bytes: Uint8Array }
/** The one type main puts on the clipboard. The window draws every other type to PNG first, which also turns a JPEG the way its EXIF says, as the viewer shows it. */
export const CLIPBOARD_TYPE: ImageType = 'image/png'

/**
 * One place to type a message: a chat that has a session, a bot's unstarted chat, the one
 * new-chat view, or a group chat.
 */
/** `quick`: the quick entry box's one draft. */
export type DraftKey = `chat:${SessionId}` | `bot:${BotId}` | 'new' | 'quick' | `group:${GroupId}`
/** `bot` is the bot of the chat the draft was typed in, so it can be matched to that bot's list. Empty `text`, no attachments and no quote: no draft. */
export interface Draft { readonly key: DraftKey; readonly bot: BotId | null; readonly text: string; readonly attachments: readonly Attachment[]; readonly quote: Quote | null }

/** A file Highwing was asked to hold for a message: held, or refused with plain words that name it. */
export type StageResult = { readonly ok: true; readonly attachment: Attachment } | { readonly ok: false; readonly name: string; readonly reason: string }

/** A file dropped on the window: its path on this computer, or null for one that has none, such as an image dragged out of a web page. */
export interface DroppedFile { readonly name: string; readonly path: string | null }

/** More ids than a message could ever carry. Hermes takes 10 images, and a window has no reason to send more files than that. */
export const MAX_ATTACHMENTS = 64

/** `set`: the picture was sent and Hermes kept it. `cancelled`: the user closed the file picker, and nothing was sent. */
export type PictureChoice = 'set' | 'cancelled'
export type PictureFile = string | 'cancelled'

export interface Bridge {
  watch<T extends Topic>(topic: T, onPush: (push: Push<T>) => void): () => void
  /** `epoch`: the connection the window sent it for, which is `epochOf` the newest setup it has. Main refuses a chat command sent for any other. */
  run<C extends WindowCommand>(command: C, epoch: number): Promise<CommandOutcome<AppResult<C>>>
  file(request: FileRequest): Promise<FileOutcome>
  inlinePage(request: InlinePageRequest): Promise<InlinePageOutcome>
  image(request: ImageRequest): Promise<ImageOutcome>
  /** Asks where to save the picture, or takes a verify run's folder. Answers where it went, or null when the user cancelled. */
  saveImage(image: ImageFile): Promise<CommandOutcome<string | null>>
  /** Puts the picture on the clipboard. PNG only. */
  copyImage(image: ImageFile): Promise<CommandOutcome<void>>
  drafts(): Promise<readonly Draft[]>
  /** Keeps the draft on disk, or deletes it when it is empty. Applied in the order a window sends them. */
  keepDraft(draft: Draft): void
  /** Main shows a file picker, checks the picked file and sends it as the bot's picture. `epoch` is as for `run`: main refuses a bot of an older connection. */
  pickBotPicture(bot: BotId, epoch: number): Promise<CommandOutcome<PictureChoice>>
  /** Main shows the same picker and checks the file the same way, and answers the picture. Nothing is sent to Hermes. */
  choosePicture(): Promise<CommandOutcome<PictureFile>>
  /** The kanban board of the connected Hermes, read afresh. */
  taskBoard(): Promise<CommandOutcome<TaskBoard>>
  /** What the bot's Hermes profile remembers in MEMORY.md and USER.md, read afresh. */
  botMemory(bot: BotId): Promise<CommandOutcome<BotMemory>>
  /** The chat working on a card, read afresh. null: the card has none yet. */
  taskChat(id: string): Promise<CommandOutcome<TaskChat | null>>
  /** The bot's always-allow and deny rules, read afresh from its Hermes. `bot` null: the profile the connection itself reaches. `epoch` is as for `run`. */
  commandRules(bot: BotId | null, epoch: number): Promise<CommandOutcome<CommandRules>>
  /** Adds or removes one rule, and answers the rules as Hermes holds them afterwards. `bot` and `epoch` are as for `commandRules`. */
  editCommandRule(bot: BotId | null, edit: RuleEdit, epoch: number): Promise<CommandOutcome<CommandRules>>
  /** Whether the bot's Hermes starts its screen by itself when a tool needs one, read afresh. `bot` and `epoch` are as for `commandRules`. */
  screenAutoStart(bot: BotId | null, epoch: number): Promise<CommandOutcome<boolean>>
  /** Saves that setting, and answers it as Hermes holds it afterwards. */
  setScreenAutoStart(bot: BotId | null, on: boolean, epoch: number): Promise<CommandOutcome<boolean>>
  /** The newest runs of a routine, read afresh from Hermes. */
  routineRuns(bot: BotId, routine: RoutineId): Promise<CommandOutcome<readonly RoutineRun[]>>
  /** Whether the connected Hermes serves the routes that run a routine and change its schedule. `routine` is any routine of the bot, which the probe asks about. */
  routineEditsOffered(bot: BotId, routine: RoutineId): Promise<boolean>
  /**
   * Asks Hermes to run the routine now, or to change its schedule, and answers the routine as Hermes then holds it. A run answers
   * only when the job has run. `epoch` is as for `run`: main refuses a routine of an older connection.
   */
  editRoutine(bot: BotId, routine: RoutineId, edit: RoutineEdit, epoch: number): Promise<CommandOutcome<Edited>>
  /** Opens the file dialog and holds each file picked, in the order picked. Nothing picked: an empty list. */
  attachPick(): Promise<readonly StageResult[]>
  /** Holds the image on the clipboard. No image there: an empty list. */
  attachPaste(): Promise<readonly StageResult[]>
  /** Holds the files of a drop. The window never names a path: the bridge reads it from each `File`. */
  attachDropped(files: readonly File[]): Promise<readonly StageResult[]>
  /** Hermes turns the recording into text, which comes back to the composer. Nothing goes to the chat. `epoch` is as for `run`. */
  transcribe(recording: Recording, epoch: number): Promise<CommandOutcome<string>>
  /**
   * Asks main for a live view of the `screen` topic's bot. Main answers with a `MessagePort`, posted to the window as the message
   * `{ [SCREEN_PORT]: request }`, that carries `ScreenFrame`s one way and the view's input bytes, or `'close'`, the other. `epoch`
   * is as for `run`. `request` names the ask, so a view takes only the port it asked for.
   */
  openScreen(epoch: number, request: number): void
  /** Zooms this window by half a level, or back to actual size. */
  zoom(how: 'in' | 'out' | 'reset'): void
  /** Main takes it from the quick entry window only. */
  quickEntry(event: QuickEntryEvent): void
}

/** The key of the window message that carries a live view's port. */
export const SCREEN_PORT = 'highwing:screen-port'
/** What main sends on a live view's port: `'open'` once the socket is up, then the screen's RFB bytes, then why it closed, once. */
export type ScreenFrame = 'open' | ArrayBuffer | { readonly closed: number }

export const CHANNEL = {
  watch: 'highwing:watch', unwatch: 'highwing:unwatch', push: 'highwing:push', run: 'highwing:run', file: 'highwing:file', inlinePage: 'highwing:inline-page', image: 'highwing:image', saveImage: 'highwing:save-image', copyImage: 'highwing:copy-image',
  drafts: 'highwing:drafts', keepDraft: 'highwing:keep-draft', pickPicture: 'highwing:pick-picture', choosePicture: 'highwing:choose-picture', attachPick: 'highwing:attach-pick',
  attachPaste: 'highwing:attach-paste', attachDrop: 'highwing:attach-drop', screen: 'highwing:screen', taskBoard: 'highwing:task-board', taskChat: 'highwing:task-chat', commandRules: 'highwing:command-rules', editCommandRule: 'highwing:edit-command-rule', screenAutoStart: 'highwing:screen-auto-start', setScreenAutoStart: 'highwing:set-screen-auto-start', routineRuns: 'highwing:routine-runs', routineEditsOffered: 'highwing:routine-edits-offered', editRoutine: 'highwing:edit-routine', botMemory: 'highwing:bot-memory', transcribe: 'highwing:transcribe', quickEntry: 'highwing:quick-entry'
} as const

const WEB_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:'])
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/
const PAGE_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:'])

/** The links a reply may open, in the user's browser. Shared so the renderer draws only links main will open. */
export const isWebLink = (url: string): boolean => WEB_SCHEMES.has(URL.parse(url)?.protocol ?? '')
/** A link the pane may show and Open in browser may open: http and https only. */
export const isWebPage = (url: string): boolean => PAGE_SCHEMES.has(URL.parse(url)?.protocol ?? '')

const splice = <T>(held: readonly T[], tail: Tail<T>): readonly T[] => [...held.slice(0, tail.from), ...tail.items]

export function applyPush<T extends Topic>(current: TopicValue<T> | undefined, currentRev: number, push: Push<T>): { readonly value: TopicValue<T>; readonly rev: number } | 'need-full' {
  if ('full' in push) return { value: push.full, rev: push.rev }
  if (current === undefined || push.rev !== currentRev + 1) return 'need-full'
  const held = current as Session
  const { changed, history, run } = push.patch
  const next: Session = {
    ...held,
    ...changed,
    history: splice(held.history, history),
    run: run.state === 'idle'
      ? run
      : { ...run.head, turn: { ...run.turn, items: splice(held.run.state === 'running' ? held.run.turn.items : [], run.items) } }
  }
  return { value: next as TopicValue<T>, rev: push.rev }
}

type Obj = { readonly [key: string]: unknown }
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string'
const filled = (value: unknown): value is string => text(value) && value.trim() !== ''
const sessionIdOf = (raw: Obj) => (filled(raw.sessionId) ? (raw.sessionId as SessionId) : null)
const botIdOf = (raw: unknown) => (filled(raw) ? (raw as BotId) : null)

/** The query a chat's own window loads with. */
export const poppedQuery = ({ sessionId, bot }: PoppedChat): Record<string, string> => (bot === null ? { chat: sessionId } : { chat: sessionId, bot })

/** The chat a window's query names. null: the query names none, so the window is the main one. */
export function poppedChatOf(search: string): PoppedChat | null {
  const query = new URLSearchParams(search)
  const sessionId = query.get('chat')
  return filled(sessionId) ? { sessionId: sessionId as SessionId, bot: botIdOf(query.get('bot')) } : null
}
const isBotMark = (raw: unknown): raw is BotMark => (BOT_MARKS as readonly unknown[]).includes(raw)
const modelOptionOf = (raw: unknown): ModelOption | null =>
  isObject(raw) && filled(raw.id) && filled(raw.provider) && text(raw.providerName)
    ? { id: raw.id as ModelOption['id'], provider: raw.provider, providerName: raw.providerName }
    : null
const draftOf = (raw: unknown): BotDraft | null => {
  if (!isObject(raw) || !filled(raw.name) || !text(raw.description) || !text(raw.persona)) return null
  const model = raw.model === null ? null : modelOptionOf(raw.model)
  return raw.model !== null && model === null ? null : { name: raw.name, description: raw.description, model, persona: raw.persona }
}
const editOf = (raw: unknown): BotEdit | null => {
  if (!isObject(raw)) return null
  const { name, description, persona } = raw
  if (!(name === undefined || filled(name)) || !(description === undefined || text(description)) || !(persona === undefined || text(persona))) return null
  const edit = { ...(name === undefined ? {} : { name }), ...(description === undefined ? {} : { description }), ...(persona === undefined ? {} : { persona }) }
  return Object.keys(edit).length > 0 ? edit : null
}
const groupDraftOf = (raw: unknown): GroupDraft | null => {
  if (!isObject(raw) || !isGroupId(raw.group) || !filled(raw.name) || raw.name.trim().length > GROUP_NAME_MAX || !Array.isArray(raw.bots)) return null
  const bots = raw.bots.map(botIdOf)
  const fits = bots.length >= GROUP_SIZE.min && bots.length <= GROUP_SIZE.max && new Set(bots).size === bots.length
  return fits && !bots.includes(null) ? { group: raw.group, name: raw.name.trim(), bots: bots as BotId[] } : null
}
const revisionOf = (raw: unknown): number | null | undefined =>
  raw === null ? null : Number.isInteger(raw) && (raw as number) >= 0 ? (raw as number) : undefined
const isHeader = (raw: unknown): raw is Header => isObject(raw) && Object.keys(raw).length === 2 && filled(raw.name) && filled(raw.value)
const setupOf = (raw: unknown): ServerSetup | null => {
  if (!isObject(raw) || !filled(raw.name)) return null
  const name = raw.name
  if (raw.kind === 'address') {
    return text(raw.url) && isWebPage(raw.url) && Array.isArray(raw.headers) && raw.headers.every(isHeader) ? { kind: 'address', name, url: raw.url, headers: raw.headers } : null
  }
  return raw.kind === 'command' && filled(raw.command) && texts(raw.args) ? { kind: 'command', name, command: raw.command, args: raw.args } : null
}
const REFS: { readonly [K in ChatRef['kind']]: (raw: Obj) => Extract<ChatRef, { kind: K }> | null } = {
  bot: raw => {
    const bot = botIdOf(raw.bot)
    return bot && { kind: 'bot', bot }
  },
  new: raw => {
    if (!filled(raw.draftId)) return null
    if (raw.bot === null) return { kind: 'new', bot: null, draftId: raw.draftId }
    const bot = botIdOf(raw.bot)
    return bot && { kind: 'new', bot, draftId: raw.draftId }
  },
  chat: raw => {
    const sessionId = sessionIdOf(raw)
    const bot = botIdOf(raw.bot)
    if (sessionId === null || (raw.bot !== undefined && bot === null)) return null
    return { kind: 'chat', sessionId, ...(bot === null ? {} : { bot }) }
  },
  run: raw => {
    const sessionId = sessionIdOf(raw)
    const bot = botIdOf(raw.bot)
    return sessionId && bot && { kind: 'run', bot, sessionId }
  },
  link: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && { kind: 'link', sessionId }
  },
  group: raw => (isGroupId(raw.group) ? { kind: 'group', group: raw.group } : null)
}
const chatRefOf = (raw: unknown): ChatRef | null =>
  isObject(raw) && text(raw.kind) && Object.hasOwn(REFS, raw.kind) ? REFS[raw.kind as ChatRef['kind']](raw) : null
const unstartedOf = (raw: unknown): Unstarted | null => {
  const ref = isObject(raw) && raw.sessionId === null ? chatRefOf(raw) : null
  return ref?.kind === 'bot' || ref?.kind === 'new' ? { ...ref, sessionId: null } : null
}
const webPage = (raw: unknown): raw is string => text(raw) && isWebPage(raw)
const petIdeaOf = (raw: unknown): PetIdea | null => {
  if (!isObject(raw)) return null
  if (raw.from === 'bot') return { from: 'bot' }
  return raw.from === 'words' && filled(raw.words) ? { from: 'words', words: raw.words } : null
}
const petPickOf = (raw: unknown): PetPick | null => {
  if (!isObject(raw)) return null
  if (raw.from === 'drawn') return filled(raw.sketch) ? { from: 'drawn', sketch: raw.sketch as PetSketchId } : null
  return raw.from === 'gallery' && text(raw.slug) && isPetSlug(raw.slug) && (raw.url === null || webPage(raw.url)) ? { from: 'gallery', slug: raw.slug, url: raw.url } : null
}
const place = (raw: unknown): raw is number => typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
const rectOf = (raw: unknown): Rect | null =>
  isObject(raw) && place(raw.x) && place(raw.y) && place(raw.width) && place(raw.height) ? { x: raw.x, y: raw.y, width: raw.width, height: raw.height } : null
const attachmentIdsOf = (raw: unknown): readonly AttachmentId[] | null => {
  if (raw === undefined) return []
  return Array.isArray(raw) && raw.length <= MAX_ATTACHMENTS && raw.every(filled) ? (raw as AttachmentId[]) : null
}
const attachmentOf = (raw: unknown): Attachment | null =>
  isObject(raw) && filled(raw.id) && filled(raw.name) && (raw.kind === 'image' || raw.kind === 'file') && Number.isSafeInteger(raw.size) && (raw.size as number) >= 0
    ? { id: raw.id as AttachmentId, name: raw.name, kind: raw.kind, size: raw.size as number }
    : null
function replyOf(raw: unknown): PromptReply | null {
  if (!isObject(raw)) return null
  if (raw.kind === 'deny') return filled(raw.tell) ? { kind: 'deny', tell: raw.tell } : null
  return (raw.kind === 'choice' || raw.kind === 'text') && text(raw.value) ? { kind: raw.kind, value: raw.value } : null
}

const BUSY_MODES: readonly string[] = ['queue', 'steer', 'interrupt'] satisfies BusyMode[]
const ROW_ACTIONS: readonly string[] = ['cancel', 'sendNow', 'release'] satisfies Exclude<QueuedAction, 'edit'>[]

const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(text)
const valuesOf = (raw: unknown): { readonly [field: string]: string } | null => (isObject(raw) && Object.values(raw).every(text) ? raw as { readonly [field: string]: string } : null)

function requestReplyOf(raw: unknown): RequestReply | null {
  if (!isObject(raw)) return null
  switch (raw.kind) {
    case 'secret':
      if (!text(raw.value) || !(raw.identifier === undefined || text(raw.identifier))) return null
      return { kind: 'secret', value: raw.value, ...(raw.identifier === undefined ? {} : { identifier: raw.identifier }) }
    case 'lock':
      return filled(raw.question) && (raw.answer === null || texts(raw.answer)) ? { kind: 'lock', question: raw.question, answer: raw.answer } : null
    case 'skip':
      return { kind: 'skip' }
    case 'connect': {
      const values = raw.values === undefined ? undefined : valuesOf(raw.values)
      if (!filled(raw.target) || !(raw.as === 'approved' || raw.as === 'skipped') || values === null) return null
      return { kind: 'connect', target: raw.target, as: raw.as, ...(values === undefined ? {} : { values }) }
    }
    default:
      return null
  }
}

function controlActionOf(raw: unknown): ControlAction | null {
  if (!isObject(raw)) return null
  if (raw.act === 'subgoal.add') return filled(raw.text) ? { act: 'subgoal.add', text: raw.text } : null
  if (raw.act === 'subgoal.remove') return Number.isInteger(raw.index) && (raw.index as number) >= 1 ? { act: 'subgoal.remove', index: raw.index as number } : null
  const act = PLAIN_CONTROLS.find(held => held === raw.act)
  return act === undefined ? null : { act }
}

function restoreScopeOf(raw: unknown): RestoreScope | null {
  if (!isObject(raw)) return null
  if (raw.kind === 'file') return filled(raw.path) ? { kind: 'file', path: raw.path } : null
  return raw.kind === 'folder' && (raw.edits === 'keep' || raw.edits === 'overwrite') ? { kind: 'folder', edits: raw.edits } : null
}

type Validators = { readonly [K in WindowCommand['do']]: (raw: Obj) => Extract<WindowCommand, { do: K }> | null }

export const validators: Validators = {
  open: raw => {
    const ref = chatRefOf(raw.ref)
    if (raw.upFront === undefined) return ref && { do: 'open', ref }
    return raw.upFront === true && ref?.kind === 'new' && ref.bot !== null ? { do: 'open', ref: { kind: 'new', bot: ref.bot, draftId: ref.draftId }, upFront: true } : null
  },
  start: raw => {
    const chat = unstartedOf(raw.chat)
    const attachments = attachmentIdsOf(raw.attachments)
    return chat && attachments && filled(raw.text) ? { do: 'start', chat, text: raw.text, attachments } : null
  },
  send: raw => {
    const sessionId = sessionIdOf(raw)
    const attachments = attachmentIdsOf(raw.attachments)
    if (!sessionId || !attachments || !filled(raw.text)) return null
    if (raw.busy === undefined) return { do: 'send', sessionId, text: raw.text, attachments }
    return text(raw.busy) && BUSY_MODES.includes(raw.busy) ? { do: 'send', sessionId, text: raw.text, attachments, busy: raw.busy as BusyMode } : null
  },
  side: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && (raw.kind === 'btw' || raw.kind === 'background') && filled(raw.text) ? { do: 'side', sessionId, kind: raw.kind, text: raw.text } : null
  },
  move: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && filled(raw.cwd) ? { do: 'move', sessionId, cwd: raw.cwd } : null
  },
  compress: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && (raw.focus === null || filled(raw.focus)) ? { do: 'compress', sessionId, focus: raw.focus } : null
  },
  export: raw => {
    const sessionId = sessionIdOf(raw)
    const format = EXPORT_FORMATS.find(held => held === raw.format)
    return sessionId && format !== undefined ? { do: 'export', sessionId, format } : null
  },
  rewind: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && Number.isInteger(raw.rowId) && (raw.rowId as number) > 0 && filled(raw.text)
      ? { do: 'rewind', sessionId, rowId: raw.rowId as number, text: raw.text }
      : null
  },
  branch: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && Number.isInteger(raw.rowId) && (raw.rowId as number) > 0 && filled(raw.branchId)
      ? { do: 'branch', sessionId, rowId: raw.rowId as number, branchId: raw.branchId as BranchId }
      : null
  },
  versions: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && { do: 'versions', sessionId }
  },
  readMessages: raw => (Number.isSafeInteger(raw.step) && (raw.step as number) >= 0 ? { do: 'readMessages', step: raw.step as number } : null),
  stop: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && { do: 'stop', sessionId }
  },
  answer: raw => {
    const sessionId = sessionIdOf(raw)
    if (sessionId === null) return null
    if (filled(raw.requestId)) {
      const reply = requestReplyOf(raw.reply)
      return reply && { do: 'answer', sessionId, requestId: raw.requestId as RequestId, reply }
    }
    const reply = replyOf(raw.reply)
    return filled(raw.promptId) && reply ? { do: 'answer', sessionId, promptId: raw.promptId as PromptId, reply } : null
  },
  discard: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && filled(raw.inputId) ? { do: 'discard', sessionId, inputId: raw.inputId as Extract<Command, { do: 'discard' }>['inputId'] } : null
  },
  queued: raw => {
    const sessionId = sessionIdOf(raw)
    if (!sessionId || !filled(raw.admissionId)) return null
    const row = { do: 'queued', sessionId, admissionId: raw.admissionId as AdmissionId } as const
    if (raw.action === 'edit') return filled(raw.text) ? { ...row, action: 'edit', text: raw.text } : null
    return text(raw.action) && ROW_ACTIONS.includes(raw.action) ? { ...row, action: raw.action as Exclude<QueuedAction, 'edit'> } : null
  },
  rename: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && filled(raw.title) ? { do: 'rename', sessionId, title: raw.title } : null
  },
  retitle: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && { do: 'retitle', sessionId }
  },
  archive: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && typeof raw.archived === 'boolean' ? { do: 'archive', sessionId, archived: raw.archived } : null
  },
  remove: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && { do: 'remove', sessionId }
  },
  pin: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && typeof raw.pinned === 'boolean' ? { do: 'pin', sessionId, pinned: raw.pinned } : null
  },
  loadEarlier: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && { do: 'loadEarlier', sessionId }
  },
  models: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && { do: 'models', sessionId }
  },
  pickModel: raw => {
    const sessionId = sessionIdOf(raw)
    const model = modelOptionOf(raw.model)
    if (!sessionId || !model || !(raw.confirm === undefined || filled(raw.confirm))) return null
    return { do: 'pickModel', sessionId, model, ...(raw.confirm === undefined ? {} : { confirm: raw.confirm }) }
  },
  completePath: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && typeof raw.word === 'string' && raw.word.startsWith('@') ? { do: 'completePath', sessionId, word: raw.word } : null
  },
  contextBreakdown: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && { do: 'contextBreakdown', sessionId }
  },
  accountUsage: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && { do: 'accountUsage', sessionId }
  },
  createBot: raw => {
    const draft = draftOf(raw.draft)
    const picture = raw.picture === null ? null : pictureDataUrlOf(raw.picture, PICTURE_MAX_BYTES)
    return draft && (raw.picture === null || picture !== null) ? { do: 'createBot', draft, picture } : null
  },
  createFromTemplate: raw => {
    const answers = isObject(raw.answers) ? raw.answers : null
    const template = BOT_TEMPLATES.find(({ id }) => id === raw.template)
    const picture = pictureDataUrlOf(raw.picture, PICTURE_MAX_BYTES)
    return template !== undefined && answers !== null && text(answers.name) && text(answers.folder) && text(answers.time) && picture !== null
      ? { do: 'createFromTemplate', template: template.id, answers: { name: answers.name, folder: answers.folder, time: answers.time }, picture }
      : null
  },
  canGeneratePicture: () => ({ do: 'canGeneratePicture' }),
  canDeleteBots: () => ({ do: 'canDeleteBots' }),
  speechToText: () => ({ do: 'speechToText' }),
  deleteBot: raw => {
    const bot = botIdOf(raw.bot)
    return bot ? { do: 'deleteBot', bot } : null
  },
  generatePicture: raw => (filled(raw.prompt) ? { do: 'generatePicture', prompt: raw.prompt } : null),
  pets: () => ({ do: 'pets' }),
  petPicture: raw => (text(raw.slug) && isPetSlug(raw.slug) && (raw.url === null || webPage(raw.url)) ? { do: 'petPicture', slug: raw.slug, url: raw.url } : null),
  apps: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'apps', bot }
  },
  connectApp: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    if (!filled(raw.slug) || (raw.bot !== null && bot === null) || !(raw.connectionId === null || filled(raw.connectionId))) return null
    return { do: 'connectApp', slug: raw.slug, bot, connectionId: raw.connectionId }
  },
  appSignIn: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    if (!filled(raw.opId) || (raw.bot !== null && bot === null)) return null
    return { do: 'appSignIn', opId: raw.opId, bot }
  },
  removeApp: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    if (!filled(raw.connectionId) || (raw.bot !== null && bot === null)) return null
    return { do: 'removeApp', connectionId: raw.connectionId, bot }
  },
  memory: () => ({ do: 'memory' }),
  saveMemory: raw => (filled(raw.id) && text(raw.text) ? { do: 'saveMemory', id: raw.id, text: raw.text } : null),
  removeMemory: raw => (filled(raw.id) ? { do: 'removeMemory', id: raw.id } : null),
  botModels: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'botModels', bot }
  },
  takeControl: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'takeControl', bot }
  },
  handBack: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'handBack', bot }
  },
  checkScreen: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'checkScreen', bot }
  },
  startScreen: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'startScreen', bot }
  },
  installScreen: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'installScreen', bot }
  },
  answerScreenAsk: raw => (filled(raw.requestId) && (raw.password === null || (text(raw.password) && raw.password !== ''))
    ? { do: 'answerScreenAsk', requestId: raw.requestId as RequestId, password: raw.password }
    : null),
  configStamp: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'configStamp', bot }
  },
  botModelSettings: raw => {
    const bot = botIdOf(raw.bot)
    return bot && { do: 'botModelSettings', bot }
  },
  setBotModel: raw => {
    const bot = botIdOf(raw.bot)
    const model = modelOptionOf(raw.model)
    if (!bot || !model || !(raw.confirm === undefined || raw.confirm === true)) return null
    return { do: 'setBotModel', bot, model, ...(raw.confirm === true ? { confirm: true } : {}) }
  },
  taskModels: raw => {
    const bot = botIdOf(raw.bot)
    return bot && { do: 'taskModels', bot }
  },
  setTaskModel: raw => {
    const bot = botIdOf(raw.bot)
    const model = raw.model === null ? null : modelOptionOf(raw.model)
    if (!bot || !filled(raw.task) || raw.task === '__reset__' || (raw.model !== null && model === null) || !(raw.confirm === undefined || raw.confirm === true)) return null
    return { do: 'setTaskModel', bot, task: raw.task, model, ...(raw.confirm === true ? { confirm: true } : {}) }
  },
  resetTaskModels: raw => {
    const bot = botIdOf(raw.bot)
    return bot && { do: 'resetTaskModels', bot }
  },
  setBotBackup: raw => {
    const bot = botIdOf(raw.bot)
    const model = raw.model === null ? null : modelOptionOf(raw.model)
    return bot && (raw.model === null || model !== null) ? { do: 'setBotBackup', bot, model } : null
  },
  describeBot: raw => {
    const bot = botIdOf(raw.bot)
    return bot && { do: 'describeBot', bot }
  },
  listRoutines: raw => {
    const bot = botIdOf(raw.bot)
    return bot && { do: 'listRoutines', bot }
  },
  readLibrary: raw => {
    const bot = botIdOf(raw.bot)
    return bot && Number.isSafeInteger(raw.step) && (raw.step as number) >= 0 ? { do: 'readLibrary', bot, step: raw.step as number } : null
  },
  previewLibraryItem: raw => {
    const bot = botIdOf(raw.bot)
    return bot && filled(raw.id) ? { do: 'previewLibraryItem', bot, id: raw.id as LibraryItemId } : null
  },
  saveLibraryItem: raw => {
    const bot = botIdOf(raw.bot)
    return bot && filled(raw.id) ? { do: 'saveLibraryItem', bot, id: raw.id as LibraryItemId } : null
  },
  controlRoutine: raw => {
    const bot = botIdOf(raw.bot)
    const action = ROUTINE_ACTIONS.find(held => held === raw.action)
    return bot !== null && filled(raw.routine) && action !== undefined ? { do: 'controlRoutine', bot, routine: raw.routine as RoutineId, action } : null
  },
  editBot: raw => {
    const bot = botIdOf(raw.bot)
    const edit = editOf(raw.edit)
    const revision = revisionOf(raw.revision)
    return bot && edit && revision !== undefined ? { do: 'editBot', bot, edit, revision } : null
  },
  setSkill: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return (raw.bot === null || bot !== null) && filled(raw.name) && typeof raw.enabled === 'boolean' ? { do: 'setSkill', bot, name: raw.name, enabled: raw.enabled } : null
  },
  skillText: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return (raw.bot === null || bot !== null) && filled(raw.name) ? { do: 'skillText', bot, name: raw.name } : null
  },
  removeBotPicture: raw => {
    const bot = botIdOf(raw.bot)
    return bot && { do: 'removeBotPicture', bot }
  },
  // Carries no picture, so a window gains no way to store bytes on a bot (#115): Hermes draws the pet and stores it itself.
  drawBotPicture: raw => {
    const bot = botIdOf(raw.bot)
    return bot && { do: 'drawBotPicture', bot }
  },
  sketchBotPets: raw => {
    const bot = botIdOf(raw.bot)
    const idea = petIdeaOf(raw.idea)
    return bot && idea && { do: 'sketchBotPets', bot, idea }
  },
  // Names a gallery pet or a pet the hub holds, never a picture, so a window still can't store bytes on a bot (#115).
  useBotPet: raw => {
    const bot = botIdOf(raw.bot)
    const pet = petPickOf(raw.pet)
    return bot && pet && { do: 'useBotPet', bot, pet }
  },
  botPicture: raw => {
    const bot = botIdOf(raw.bot)
    return bot && { do: 'botPicture', bot }
  },
  toolServers: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'toolServers', bot }
  },
  plugins: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'plugins', bot }
  },
  setPlugin: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return (raw.bot === null || bot !== null) && filled(raw.key) && typeof raw.enabled === 'boolean' ? { do: 'setPlugin', bot, key: raw.key, enabled: raw.enabled } : null
  },
  installPlugin: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return (raw.bot !== null && bot === null) || !filled(raw.name) ? null : { do: 'installPlugin', bot, name: raw.name }
  },
  tools: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    const sessionId = sessionIdOf(raw)
    return (raw.bot !== null && bot === null) || (raw.sessionId !== null && sessionId === null) ? null : { do: 'tools', bot, sessionId }
  },
  setToolset: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return (raw.bot === null || bot !== null) && filled(raw.name) && typeof raw.enabled === 'boolean' ? { do: 'setToolset', bot, name: raw.name, enabled: raw.enabled } : null
  },
  computerUse: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'computerUse', bot }
  },
  startToolsetSetup: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return (raw.bot !== null && bot === null) || !filled(raw.toolset) || !filled(raw.key) ? null : { do: 'startToolsetSetup', bot, toolset: raw.toolset, key: raw.key }
  },
  toolsetSetup: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return raw.bot !== null && bot === null ? null : { do: 'toolsetSetup', bot }
  },
  addToolServer: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    const setup = setupOf(raw.setup)
    return (raw.bot !== null && bot === null) || setup === null ? null : { do: 'addToolServer', bot, setup }
  },
  removeToolServer: raw => {
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return (raw.bot !== null && bot === null) || !filled(raw.name) ? null : { do: 'removeToolServer', bot, name: raw.name }
  },
  createGroup: raw => {
    const draft = groupDraftOf(raw.draft)
    return draft && { do: 'createGroup', draft }
  },
  markBot: raw => {
    const bot = botIdOf(raw.bot)
    return bot && isBotMark(raw.mark) ? { do: 'markBot', bot, mark: raw.mark } : null
  },
  setBotMuted: raw => {
    const bot = botIdOf(raw.bot)
    return bot && typeof raw.muted === 'boolean' ? { do: 'setBotMuted', bot, muted: raw.muted } : null
  },
  setBotUnread: raw => {
    const bot = botIdOf(raw.bot)
    return bot && typeof raw.unread === 'boolean' ? { do: 'setBotUnread', bot, unread: raw.unread } : null
  },
  passwordManagers: raw => {
    const bot = botIdOf(raw.bot)
    return bot && { do: 'passwordManagers', bot }
  },
  usePasswordManager: raw => {
    const bot = botIdOf(raw.bot)
    return bot && isManagerName(raw.manager) && typeof raw.use === 'boolean' ? { do: 'usePasswordManager', bot, manager: raw.manager, use: raw.use } : null
  },
  unlockPasswordManager: raw => {
    const bot = botIdOf(raw.bot)
    return bot && isManagerName(raw.manager) && text(raw.password) && raw.password !== '' ? { do: 'unlockPasswordManager', bot, manager: raw.manager, password: raw.password } : null
  },
  lockPasswordManager: raw => {
    const bot = botIdOf(raw.bot)
    return bot && isManagerName(raw.manager) ? { do: 'lockPasswordManager', bot, manager: raw.manager } : null
  },
  sendToGroup: raw => (isGroupId(raw.group) && filled(raw.text) ? { do: 'sendToGroup', group: raw.group, text: raw.text } : null),
  stopGroup: raw => (isGroupId(raw.group) ? { do: 'stopGroup', group: raw.group } : null),
  renameGroup: raw => (isGroupId(raw.group) && filled(raw.name) && raw.name.trim().length <= GROUP_NAME_MAX ? { do: 'renameGroup', group: raw.group, name: raw.name.trim() } : null),
  deleteGroup: raw => (isGroupId(raw.group) ? { do: 'deleteGroup', group: raw.group } : null),
  tune: raw => {
    const sessionId = sessionIdOf(raw)
    if (!sessionId) return null
    if (raw.set === 'busy') return text(raw.to) && BUSY_MODES.includes(raw.to) ? { do: 'tune', sessionId, set: 'busy', to: raw.to as BusyMode } : null
    if (raw.set === 'effort') {
      const to = raw.to === 'default' ? 'default' : EFFORTS.find(level => level === raw.to)
      return to === undefined ? null : { do: 'tune', sessionId, set: 'effort', to }
    }
    if (raw.set === 'approvals') {
      const to = APPROVAL_MODES.find(mode => mode === raw.to)
      return to === undefined ? null : { do: 'tune', sessionId, set: 'approvals', to }
    }
    if (typeof raw.on !== 'boolean') return null
    switch (raw.set) {
      case 'reasoning':
        return { do: 'tune', sessionId, set: 'reasoning', on: raw.on }
      case 'yolo':
        return { do: 'tune', sessionId, set: 'yolo', on: raw.on }
      case 'fast':
        return { do: 'tune', sessionId, set: 'fast', on: raw.on }
      default:
        return null
    }
  },
  killProcess: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && filled(raw.processId) ? { do: 'killProcess', sessionId, processId: raw.processId as ProcessId } : null
  },
  stopHelper: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && filled(raw.helperId) ? { do: 'stopHelper', sessionId, helperId: raw.helperId as HelperId } : null
  },
  control: raw => {
    const sessionId = sessionIdOf(raw)
    const action = controlActionOf(raw.action)
    return sessionId && action && { do: 'control', sessionId, action }
  },
  checkpoints: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && { do: 'checkpoints', sessionId }
  },
  checkpointDiff: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && filled(raw.checkpoint) ? { do: 'checkpointDiff', sessionId, checkpoint: raw.checkpoint as CheckpointId } : null
  },
  restore: raw => {
    const sessionId = sessionIdOf(raw)
    const scope = restoreScopeOf(raw.scope)
    return sessionId && scope && filled(raw.checkpoint) ? { do: 'restore', sessionId, checkpoint: raw.checkpoint as CheckpointId, scope } : null
  },
  react: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && filled(raw.turn) && (raw.emoji === null || filled(raw.emoji)) ? { do: 'react', sessionId, turn: raw.turn as TurnId, emoji: raw.emoji } : null
  },
  reconnect: raw => (typeof raw.start === 'boolean' ? { do: 'reconnect', start: raw.start } : null),
  checkTarget: raw => {
    const target = targetOf(raw.target)
    return target && INTOS.includes(raw.into as Into) ? { do: 'checkTarget', target, into: raw.into as Into } : null
  },
  useServer: raw => (filled(raw.server) ? { do: 'useServer', server: raw.server as ServerId } : null),
  arrangeWays: raw => {
    const ways = Array.isArray(raw.ways) ? raw.ways.map(targetOf) : null
    return ways !== null && ways.every(way => way !== null) && PICK_MODES.includes(raw.pick as PickMode) ? { do: 'arrangeWays', ways, pick: raw.pick as PickMode } : null
  },
  removeServer: raw => (filled(raw.server) ? { do: 'removeServer', server: raw.server as ServerId } : null),
  editTarget: () => ({ do: 'editTarget' }),
  keepTarget: () => ({ do: 'keepTarget' }),
  stopCheck: () => ({ do: 'stopCheck' }),
  preview: raw => (webPage(raw.url) ? { do: 'preview', url: raw.url } : null),
  browse: raw => (webPage(raw.url) ? { do: 'browse', url: raw.url } : null),
  reloadPreview: () => ({ do: 'reloadPreview' }),
  closePreview: () => ({ do: 'closePreview' }),
  openPreview: () => ({ do: 'openPreview' }),
  placePreview: raw => {
    if (raw.rect === null) return { do: 'placePreview', rect: null }
    const rect = rectOf(raw.rect)
    return rect && { do: 'placePreview', rect }
  },
  pluginCatalog: () => ({ do: 'pluginCatalog' }),
  popOut: raw => {
    const sessionId = sessionIdOf(raw)
    const bot = raw.bot === null ? null : botIdOf(raw.bot)
    return sessionId && (raw.bot === null || bot !== null) ? { do: 'popOut', sessionId, bot } : null
  },
  linkPreview: raw => (webPage(raw.url) && raw.url.length <= LINK_URL_MAX ? { do: 'linkPreview', url: raw.url } : null),
  examples: () => ({ do: 'examples' }),
  done: () => ({ do: 'done' }),
  setMode: raw => (isMode(raw.mode) ? { do: 'setMode', mode: raw.mode } : null),
  setTheme: raw => (isTheme(raw.theme) ? { do: 'setTheme', theme: raw.theme } : null),
  setAccent: raw => (isAccent(raw.accent) ? { do: 'setAccent', accent: raw.accent } : null),
  setSidebarWidth: raw => (isSidebarWidth(raw.width) ? { do: 'setSidebarWidth', width: raw.width } : null),
  setOnClose: raw => (isOnClose(raw.onClose) ? { do: 'setOnClose', onClose: raw.onClose } : null),
  setSendKey: raw => (isSendKey(raw.sendKey) ? { do: 'setSendKey', sendKey: raw.sendKey } : null),
  setShowWork: raw => (isShowWork(raw.showWork) ? { do: 'setShowWork', showWork: raw.showWork } : null),
  setSpellCheck: raw => (typeof raw.spellCheck === 'boolean' ? { do: 'setSpellCheck', spellCheck: raw.spellCheck } : null),
  setLinkPreviews: raw => (typeof raw.linkPreviews === 'boolean' ? { do: 'setLinkPreviews', linkPreviews: raw.linkPreviews } : null),
  setUpdateCheck: raw => (typeof raw.updateCheck === 'boolean' ? { do: 'setUpdateCheck', updateCheck: raw.updateCheck } : null),
  checkUpdate: () => ({ do: 'checkUpdate' }),
  installUpdate: () => ({ do: 'installUpdate' }),
  setFollowScreen: raw => (typeof raw.followScreen === 'boolean' ? { do: 'setFollowScreen', followScreen: raw.followScreen } : null),
  setQuickEntry: raw => (isQuickEntry(raw.quickEntry) ? { do: 'setQuickEntry', quickEntry: { on: raw.quickEntry.on, shortcut: raw.quickEntry.shortcut } } : null),
  snooze: raw => {
    const sessionId = sessionIdOf(raw)
    return sessionId && (raw.until === null || isTime(raw.until)) ? { do: 'snooze', sessionId, until: raw.until } : null
  },
  setNotice: raw => (isNoticeSwitch(raw.kind) && typeof raw.on === 'boolean' ? { do: 'setNotice', kind: raw.kind, on: raw.on } : null),
  testNotice: () => ({ do: 'testNotice' }),
  dismissToast: raw => (Number.isSafeInteger(raw.id) ? { do: 'dismissToast', id: raw.id as number } : null),
  coverChat: raw => (typeof raw.covered === 'boolean' ? { do: 'coverChat', covered: raw.covered } : null),
  setSounds: raw => (isSoundsChange(raw.sounds) ? { do: 'setSounds', sounds: { ...(raw.sounds.muted === undefined ? {} : { muted: raw.sounds.muted }), ...(raw.sounds.cue === undefined ? {} : { cue: raw.sounds.cue }) } } : null),
  setKeyBindings: raw => (isKeyBindings(raw.keyBindings) ? { do: 'setKeyBindings', keyBindings: raw.keyBindings } : null),
  setAppearance: raw => (isAppearance(raw.appearance) ? { do: 'setAppearance', appearance: raw.appearance } : null)
}

export function parseCommand(raw: unknown): WindowCommand | null {
  if (!isObject(raw) || !text(raw.do) || !Object.hasOwn(validators, raw.do)) return null
  return (validators[raw.do as WindowCommand['do']] as (raw: Obj) => WindowCommand | null)(raw)
}

export const parseBotId = botIdOf
export const parseRoutineId = (raw: unknown): RoutineId | null => (filled(raw) ? (raw as RoutineId) : null)

/** A run now, or a new schedule with its text trimmed. A blank or over-long schedule is refused here, and what it says is left to Hermes. */
export function parseRoutineEdit(raw: unknown): RoutineEdit | null {
  if (!isObject(raw)) return null
  if (raw.do === 'run') return { do: 'run' }
  return raw.do === 'reschedule' && filled(raw.schedule) && raw.schedule.trim().length <= SCHEDULE_MAX ? { do: 'reschedule', schedule: raw.schedule.trim() } : null
}

/** The bot of a rules call: null for the profile the connection itself reaches. undefined: neither null nor a bot. */
export const parseRulesBot = (raw: unknown): BotId | null | undefined => (raw === null ? null : botIdOf(raw) ?? undefined)

/** The longest rule an add takes. A remove names a rule the page lists, whatever its length. */
const RULE_MAX_CHARS = 4000

export function parseRuleEdit(raw: unknown): RuleEdit | null {
  if (!isObject(raw) || (raw.change !== 'add' && raw.change !== 'remove') || (raw.kind !== 'allow' && raw.kind !== 'deny')) return null
  return typeof raw.rule === 'string' && (raw.change === 'remove' || raw.rule.length <= RULE_MAX_CHARS) ? { change: raw.change, kind: raw.kind, rule: raw.rule } : null
}

export function parseFileRequest(raw: unknown): FileRequest | null {
  if (!isObject(raw) || (raw.action !== 'open' && raw.action !== 'show' && raw.action !== 'preview' && raw.action !== 'page')) return null
  const sessionId = sessionIdOf(raw)
  return sessionId && filled(raw.path) ? { action: raw.action, sessionId, path: raw.path } : null
}

export function parseInlinePageRequest(raw: unknown): InlinePageRequest | null {
  if (!isObject(raw)) return null
  const sessionId = sessionIdOf(raw)
  return sessionId && filled(raw.path) ? { sessionId, path: raw.path } : null
}

const DRAFT_KINDS: { readonly [K in Exclude<DraftKey, 'new' | 'quick'> extends `${infer Kind}:${string}` ? Kind : never]: true } = { chat: true, bot: true, group: true }
const draftKeyOf = (raw: unknown): DraftKey | null => {
  if (raw === 'new' || raw === 'quick') return raw
  if (!text(raw)) return null
  const colon = raw.indexOf(':')
  return colon > 0 && Object.hasOwn(DRAFT_KINDS, raw.slice(0, colon)) && filled(raw.slice(colon + 1)) ? (raw as DraftKey) : null
}

const heldQuoteOf = (raw: unknown): Quote | null | undefined => {
  if (raw === undefined || raw === null) return null
  return isObject(raw) && (raw.from === 'hermes' || raw.from === 'you') && filled(raw.text) ? { from: raw.from, text: raw.text } : undefined
}

/** `attachments` and `quote` may be missing, as in a draft an earlier build wrote. */
export function parseDraft(raw: unknown): Draft | null {
  if (!isObject(raw) || !text(raw.text) || !(raw.bot === null || filled(raw.bot))) return null
  const key = draftKeyOf(raw.key)
  const held = raw.attachments === undefined ? [] : Array.isArray(raw.attachments) && raw.attachments.length <= MAX_ATTACHMENTS ? raw.attachments.map(attachmentOf) : null
  const quote = heldQuoteOf(raw.quote)
  if (held === null || held.includes(null) || quote === undefined) return null
  return key && { key, bot: botIdOf(raw.bot), text: raw.text, attachments: held as Attachment[], quote }
}

/** Hermes's upload cap (hermes_cli/web_routers/audio.py:52), so a longer recording is refused here, not after the trip. */
export const RECORDING_MAX_BYTES = 25 * 1024 * 1024
const MIME = /^audio\/[\w.+-]+(?:;[\w=.+,\s-]*)?$/

export function parseRecording(raw: unknown): Recording | null {
  if (!isObject(raw) || typeof raw.mime !== 'string' || raw.mime.length > 100 || !MIME.test(raw.mime)) return null
  const { audio } = raw
  return audio instanceof Uint8Array && audio.byteLength > 0 && audio.byteLength <= RECORDING_MAX_BYTES ? { mime: raw.mime, audio } : null
}

export const isEmptyDraft = (draft: Pick<Draft, 'text' | 'attachments' | 'quote'>) => draft.text === '' && draft.attachments.length === 0 && draft.quote === null

export function parseDropped(raw: unknown): readonly DroppedFile[] | null {
  if (!Array.isArray(raw)) return null
  const files = raw.map(file => (isObject(file) && filled(file.name) && (file.path === null || (text(file.path) && ABSOLUTE.test(file.path)))
    ? { name: file.name, path: file.path as string | null }
    : null))
  return files.includes(null) ? null : (files as DroppedFile[])
}

export function parseImageRequest(raw: unknown): ImageRequest | null {
  if (!isObject(raw)) return null
  if (raw.kind === 'web') return text(raw.url) && isWebPage(raw.url) ? { kind: 'web', url: raw.url } : null
  if (raw.kind === 'attachment') return filled(raw.id) ? { kind: 'attachment', id: raw.id as AttachmentId } : null
  if (raw.kind !== 'tool' && raw.kind !== 'media') return null
  const sessionId = sessionIdOf(raw)
  return sessionId && text(raw.path) && ABSOLUTE.test(raw.path) ? { kind: raw.kind, sessionId, path: raw.path } : null
}

export function parseTopic(raw: unknown): Topic | null {
  if (isAppTopic(raw)) return raw
  return text(raw) && raw.startsWith('session:') && raw.length > 'session:'.length ? (raw as Topic) : null
}
