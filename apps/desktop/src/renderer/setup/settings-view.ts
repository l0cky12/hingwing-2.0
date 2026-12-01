import { FONT_ROLES, ROLE_ORDER, WRAP_LABELS, type FontRole } from '../../appearance'
import { NOTICE_KINDS, type NoticeKind, type ShortcutId } from '../../ipc-contract'
import { SHORTCUTS, WHEN } from '../shortcuts'

export type Page = 'connection' | 'models' | 'appearance' | 'chat' | 'composer' | 'window' | 'notifications' | 'sounds' | 'passwords' | 'permissions' | 'screen' | 'keys' | 'usage' | 'about'
export type RowId =
  | 'connection' | 'models' | 'theme' | 'accent' | 'show-work' | 'sidebar' | `font-${FontRole}` | 'chat-width' | 'contrast' | 'math' | 'motion' | 'follow-up' | 'link-previews' | 'send-key' | 'spell-check' | 'on-close' | 'quick-entry' | 'quick-shortcut' | 'notice-enabled' | `notice-${NoticeKind}` | 'notice-test' | 'notice-toasts' | 'mute' | 'cue' | 'passwords' | 'permissions' | 'allowed' | 'denied' | 'add-rule' | 'screen-auto-start' | 'follow-screen'
  | `key:${ShortcutId}` | 'usage' | 'about-app' | 'about-hermes' | 'update-check'

export const PAGES: readonly { readonly id: Page; readonly label: string; readonly lede: string }[] = [
  { id: 'connection', label: 'Connection', lede: 'The Hermes this app talks to, and how it reaches it.' },
  { id: 'models', label: 'Models', lede: 'The model each bot starts new chats on, the one Hermes switches to when that one fails, and the models its side tasks use.' },
  { id: 'appearance', label: 'Appearance', lede: 'How Highwing looks, how its text reads, and what its sidebar shows.' },
  { id: 'chat', label: 'Chat', lede: 'What the open chat does with a message you send while its bot works, and whether its links show a preview.' },
  { id: 'composer', label: 'Composer', lede: 'How the message box sends and checks what you write.' },
  { id: 'window', label: 'Window', lede: 'What closing Highwing’s window does, and the quick entry box that opens over other apps.' },
  { id: 'notifications', label: 'Notifications', lede: 'Which desktop alerts Highwing shows while it is in the background, and what it shows in its window while you use it.' },
  { id: 'sounds', label: 'Sounds', lede: 'The sound Highwing plays when a bot finishes, and whether it plays any.' },
  { id: 'passwords', label: 'Password managers', lede: 'The 1Password and Bitwarden logins each bot can use.' },
  { id: 'permissions', label: 'Permissions', lede: 'How Hermes asks before it runs a command, and which commands it always runs or never runs.' },
  { id: 'screen', label: 'Screen', lede: 'The screen a bot uses to take screenshots, click and type. It runs on the machine Hermes runs on.' },
  { id: 'keys', label: 'Keyboard shortcuts', lede: 'Each shortcut, grouped by what it acts on, and where in Highwing it works.' },
  { id: 'usage', label: 'Usage', lede: 'What this Hermes reports of its use.' },
  { id: 'about', label: 'About', lede: 'The versions of Highwing and of the Hermes it talks to, and whether Highwing checks for a newer one.' }
]

const SHORTCUT = 'keys keyboard shortcut hotkey'
const CTRL = 'ctrl control cmd command ⌘'
const NOTICE = 'notification notify alert desktop'
const SOUND = 'sound audio noise'

/** The switch of each kind of desktop alert, as Settings names it. */
export const NOTICE_ROWS: { readonly [K in NoticeKind]: { readonly label: string; readonly desc: string; readonly words: string } } = {
  approval: { label: 'Approval needed', desc: 'When a bot asks before it runs a command.', words: 'approve permission command ask' },
  input: { label: 'Input needed', desc: 'When a bot asks you a question, or for a password or a key.', words: 'question answer clarify secret password ask' },
  reply: { label: 'Response ready', desc: 'When a bot finishes its reply.', words: 'reply answer done finished complete message' },
  failed: { label: 'Turn failed', desc: 'When a bot’s turn ends in an error.', words: 'error failure fail broken' },
  process: { label: 'Background task finished', desc: 'When a command a bot left running ends.', words: 'process command terminal job done finished' },
  job: { label: 'Scheduled job finished', desc: 'When a scheduled job runs.', words: 'cron schedule routine' },
  credits: { label: 'Credit alerts', desc: 'When Hermes warns about your credits or a usage limit.', words: 'credit billing balance top up limit quota usage' }
}

const noticeRows: readonly Row[] = NOTICE_KINDS.map(kind => {
  const { label, desc, words } = NOTICE_ROWS[kind]
  return { id: `notice-${kind}` as const, page: 'notifications' as const, searchText: `${label}. ${desc} Desktop alerts. ${words} ${NOTICE}` }
})

interface Row {
  readonly id: RowId
  readonly page: Page
  readonly searchText: string
  /** The keys a Ctrl or ⌘ chord names it by, such as `k`. */
  readonly keys?: readonly string[]
}

const fontRows: readonly Row[] = ROLE_ORDER.map(role => {
  const { label, desc, face, stack, wrap } = FONT_ROLES[role]
  const words = [
    `${label}. ${desc} Default, ${face}. Size. font typeface face family size text bigger smaller larger`,
    ...(stack.endsWith('monospace') ? ['monospace mono'] : []),
    ...(wrap === null ? [] : [`${WRAP_LABELS[wrap]}. wrap scroll overflow`])
  ]
  return { id: `font-${role}` as const, page: 'appearance' as const, searchText: words.join(' ') }
})

const shortcutRows: readonly Row[] = SHORTCUTS.map(shortcut => ({
  id: `key:${shortcut.id}` as const,
  page: 'keys' as const,
  searchText: [
    `${shortcut.label}. ${WHEN[shortcut.when]}. ${shortcut.section}.`, ...shortcut.keys.filter(key => key.length > 1),
    ...(shortcut.mod === 'alt' ? [] : [CTRL]), ...(shortcut.mod === 'alt' || shortcut.mod === 'ctrlAlt' ? ['alt option ⌥'] : []), ...(shortcut.shift === true ? ['shift ⇧'] : []), SHORTCUT
  ].join(' '),
  ...(shortcut.mod === 'alt' ? {} : { keys: shortcut.keys.map(key => key.toLowerCase()) })
}))

export const ROWS: readonly Row[] = [
  { id: 'connection', page: 'connection', searchText: 'Hermes. Where Hermes runs. SSH, Web, This computer. SSH destination. Gateway address. Change. Connect. Servers. Use. Remove. In use. Add a server. Add a way in. Ways in. Pick. Fastest, In order. Move up, Move down. server host address Tailscale LAN URL sign in online switch several multiple priority fallback failover speed' },
  { id: 'models', page: 'models', searchText: 'Models. Bot. Each bot keeps its own models. Default model. New chats with this bot start on it. Backup model. Used when the default model fails. No backup. Side tasks. Automatic. Vision. Compression. Titles. Reset all. auxiliary fallback failover provider LLM switch' },
  { id: 'theme', page: 'appearance', searchText: 'Theme. System, Light, Dark. System follows your computer’s light or dark setting. mode colour color' },
  { id: 'accent', page: 'appearance', searchText: 'Accent. Bot, Ink, Slate, Plum, Olive, Mauve, Umber. Bot uses the color of the open chat’s bot. colour color tint header send button' },
  { id: 'show-work', page: 'appearance', searchText: 'Show the bot’s work. Replies only, Actions, Everything. Replies only shows the bot hopping while it works, then just its final reply. thinking reasoning thought tool call steps activity narration pet animation hide collapse verbose' },
  { id: 'sidebar', page: 'appearance', searchText: 'Show in the sidebar. Bots, Chats. Bots shows your bots. Chats shows the chats of the open bot.' },
  ...fontRows,
  { id: 'chat-width', page: 'appearance', searchText: 'Chat width. Narrow, Comfortable, Wide, Full width. How wide messages and the composer can grow in a wide window. width column measure line length' },
  { id: 'contrast', page: 'appearance', searchText: 'Contrast. Make secondary text and dividing lines stronger or softer. readable accessibility' },
  { id: 'math', page: 'appearance', searchText: 'Render math. Typeset formulas such as $x^2$ in replies. When off, replies show the formula as written. math latex tex katex formula equation' },
  { id: 'motion', page: 'appearance', searchText: 'Animations. How long menus fade and markers pulse. 0 turns animations off. animation motion speed transition reduce' },
  { id: 'follow-up', page: 'chat', searchText: `Follow-up behavior. Queue, Steer, Interrupt. Queue waits for the turn to end. Steer is read after the current step. Interrupt stops the step to read it. Changes the open chat only. Press Enter with Ctrl to do the opposite for one message. busy follow up followup while working running turn redirect correct ${CTRL}` },
  { id: 'link-previews', page: 'chat', searchText: 'Show link previews. Resting on a link in a reply asks its site for the page title and icon. When off, Highwing asks nothing. link preview hover card tooltip favicon title url site fetch privacy' },
  { id: 'send-key', page: 'composer', searchText: `Send with Ctrl+Enter. Enter adds a new line. When off, Enter sends and Shift+Enter adds a line. send key message newline line break ${CTRL}` },
  { id: 'spell-check', page: 'composer', searchText: 'Check spelling. Underline misspelled words and suggest fixes. spell check spellcheck spelling dictionary typo' },
  { id: 'on-close', page: 'window', searchText: 'When the window closes. Quit, Keep in the tray. Quit leaves Highwing. Keep in the tray leaves it running. close exit background' },
  { id: 'quick-entry', page: 'window', searchText: 'Quick entry. A small box over any app that sends a task to a bot in a new chat. quick prompt launcher spotlight popup task anywhere' },
  { id: 'quick-shortcut', page: 'window', searchText: 'Quick entry shortcut. Global shortcut hotkey keys bind command highwing --quick wayland portal' },
  { id: 'notice-enabled', page: 'notifications', searchText: `Enable notifications. Off silences every desktop alert below. Desktop alerts. master all mute silence off disable ${NOTICE}` },
  ...noticeRows,
  { id: 'notice-test', page: 'notifications', searchText: `Send test notification. Desktop alerts show only while Highwing is in the background. try check permission system focus assist do not disturb ${NOTICE}` },
  { id: 'notice-toasts', page: 'notifications', searchText: `In-app notifications. Show notifications inside Highwing. A toast inside the window when another chat finishes, fails or needs you while Highwing has focus. toast popup banner in app ${NOTICE}` },
  { id: 'mute', page: 'sounds', searchText: `Mute interface sounds. Silences the completion sound and the sound of desktop alerts. Previews still play. mute silence quiet volume ${SOUND} ${NOTICE}` },
  { id: 'cue', page: 'sounds', searchText: `Completion sound. Plays when a bot’s turn finishes. Chime, Bell, Blip. Preview. done finished reply chime ding ${SOUND}` },
  { id: 'passwords', page: 'passwords', searchText: 'Password managers. 1Password, Bitwarden. Bot. Each bot keeps its own password managers. unlock lock vault secret login master password token' },
  { id: 'permissions', page: 'permissions', searchText: 'Commands are approved on the composer. approval approve Manual, Smart, Off. YOLO' },
  { id: 'allowed', page: 'permissions', searchText: 'Always allowed. Hermes runs a command that matches one of these without asking. Each is a command, or a pattern such as podman *, or a kind of command Hermes flagged when you chose Always allow. allow allowlist always allow remove rule command_allowlist' },
  { id: 'denied', page: 'permissions', searchText: 'Denied. Hermes never runs a command that matches one of these, even with YOLO on. Each is a pattern, where * stands for any text, and capital letters don’t matter. deny block blocked forbid remove rule glob approvals.deny' },
  { id: 'add-rule', page: 'permissions', searchText: 'Add a rule. Type a command, or a pattern with * for any text, and choose what Hermes does with it. Allow, Deny. allow deny new rule glob pattern command' },
  { id: 'screen-auto-start', page: 'screen', searchText: 'Start the screen automatically when the bot needs it. Hermes starts it the first time a bot uses its computer where the machine has no display. Each bot keeps its own. computer use computer_use desktop display headless screenshot auto start autostart bot_desktop.auto_start' },
  { id: 'follow-screen', page: 'screen', searchText: 'Open the screen when the bot starts using it. The view opens beside the chat when the bot of the open chat starts using its screen or a browser. computer use computer_use browser desktop display follow raise open view watch bot screen' },
  ...shortcutRows,
  { id: 'usage', page: 'usage', searchText: 'Usage. What this Hermes reports. tokens cost plan limit quota account' },
  { id: 'about-app', page: 'about', searchText: 'App. Highwing version' },
  { id: 'about-hermes', page: 'about', searchText: 'Hermes. Hermes version' },
  { id: 'update-check', page: 'about', searchText: 'Check for updates. Highwing asks GitHub at launch and every few hours whether a newer version is out. update upgrade new version release latest check now pacman notes changelog' }
]

export type Check = 'idle' | 'checking' | 'failed'

const HIDDEN_CHECK: { readonly [C in Exclude<Check, 'idle'>]: string } = {
  checking: 'Highwing is checking the new connection.',
  failed: 'The new connection failed its check.'
}

export interface SettingsView {
  readonly heading: string
  readonly lede: string
  readonly pages: readonly Page[]
  readonly rows: ReadonlySet<RowId>
  readonly titlesPages: boolean
  readonly emptyAdvice: string | null
  readonly announcement: string | null
  readonly current: Page | null
  readonly hits: ReadonlyMap<Page, number>
  readonly hiddenCheck: string | null
}

const pageOf = (page: Page) => PAGES.find(entry => entry.id === page)!
const fold = (text: string) => text.toLowerCase().replaceAll('’', "'")

function byKey(needle: string): readonly Row[] | null {
  const chord = /^(?:ctrl|control|cmd|command|⌘)\s*\+?\s*(\S)?$/.exec(needle)
  if (chord === null) return null
  const key = chord[1]
  if (key === undefined) {
    const worded = byWords(needle)
    return ROWS.filter(row => row.keys !== undefined || worded.includes(row))
  }
  const keyed = ROWS.filter(row => row.keys?.includes(key) === true)
  return keyed.length > 0 ? keyed : ROWS.filter(row => fold(row.searchText).startsWith(needle))
}

function byWords(needle: string): readonly Row[] {
  const terms = needle.split(' ')
  return ROWS.filter(row => {
    const text = fold(`${pageOf(row.page).label} ${row.searchText}`)
    return terms.every(term => text.includes(term))
  })
}

export function settingsViewOf(page: Page, query: string, check: Check): SettingsView {
  const needle = fold(query.trim()).replace(/\s+/g, ' ')
  const hiddenCheckFrom = (rows: ReadonlySet<RowId>) => (check === 'idle' || rows.has('connection') ? null : HIDDEN_CHECK[check])
  if (needle === '') {
    const { label, lede } = pageOf(page)
    const rows = new Set(ROWS.filter(row => row.page === page).map(row => row.id))
    return { heading: label, lede, pages: [page], rows, titlesPages: false, emptyAdvice: null, announcement: null, current: page, hits: new Map(), hiddenCheck: hiddenCheckFrom(rows) }
  }
  const found = byKey(needle) ?? byWords(needle)
  const hits = new Map(PAGES.map(({ id }) => [id, found.filter(row => row.page === id).length] as const).filter(([, count]) => count > 0))
  const rows = new Set(found.map(row => row.id))
  const quoted = `“${query.trim()}”`
  const none = found.length === 0
  return {
    heading: 'Search results',
    lede: none ? `No settings match ${quoted}.` : `Settings that match ${quoted}.`,
    pages: [...hits.keys()],
    rows,
    titlesPages: true,
    emptyAdvice: none ? 'Try another word, such as theme, keys or address.' : null,
    announcement: none ? `No settings match ${quoted}.` : `${found.length} ${found.length === 1 ? 'setting' : 'settings'} found for ${quoted}`,
    current: null,
    hits,
    hiddenCheck: hiddenCheckFrom(rows)
  }
}
