import { checkTarget, gatewaysByUrl, liveRoute, openHermes, pickedRoute, remoteRoute, sshRead, timeWay, type Dialer, type Hermes, type Route } from '@highwing/hermes'
import { byKind, type BotId, type GatewayUrl, type ServerId, type Servers, type SshHost, type Target } from '@highwing/hermes/domain'
import { fixtureDownload, fixtureLatency, fixtureCall, fixtureTranscribe, loadFixture, maskedFrame, recordingDialer, scriptedDialer } from '@highwing/hermes/testing'
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, safeStorage, session, shell, type OpenDialogOptions } from 'electron'
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { version } from '../../package.json'
import { APP_ID } from './app-id'
import { attachmentStore, ATTACHMENTS_DIR, desktopSources, HERMES_LIMITS } from './attachments'
import { bringForward, chatWindows, closeOnNewConnection } from './chat-windows'
import { feed, ownConnection, pinnedConnection, refreshBotsOnFocus, type ConnectionOwner } from './connection'
import { ownIntro } from './intro'
import { desktopMenus, recordingMenus } from './context-menu'
import { seedDictionary } from './dictionary'
import { desktopOpener, recordingOpener, type Opener } from './files'
import { desktopImageClipboard, desktopImageDeps, fixtureImageDeps, imageLoader } from './images'
import { draftStore, DRAFTS_DIR } from './drafts'
import { serveWindows, type Updates } from './ipc'
import { desktopLinkCardDeps, linkCards } from './link-cards'
import { ownLibrary } from './library'
import { desktopCatalogDeps, fixtureCatalogDeps, pluginCatalog } from './plugin-catalog'
import { serveScreen } from './screen'
import { dbusSend, hasSecretService } from './keyring'
import { chatLinks } from './links'
import { ACCENT, APPEARANCE, FOLLOW_SCREEN, KEY_BINDINGS, LAST_BOTS, LINK_PREVIEWS, MODE, MUTED_BOTS, NOTICES, ON_CLOSE, preferenceStore, QUICK_ENTRY, type PreferenceStore, SEND_KEY, SHOW_WORK, SIDEBAR_WIDTH, SNOOZES, SOUNDS, SPELL_CHECK, THEME, UPDATE_CHECK } from './preferences'
import { desktopNotifier, NOTICE_CLICK, NOTICE_PRESS, notify, recordingCue, recordingNotifier, testNotice, toastShelf } from './notify'
import { installTray } from './tray'
import { asksQuickEntry, offerChat, quickCommand, quickEntry, type QuickEntryOwner } from './quick-entry'
import { choosePicture, pickPicture, readHead } from './picture'
import { inlinePages, INLINE_SCHEME } from './inline-page'
import { previewPane, registerPageSchemes } from './preview'
import { probeKeep, PROBES, type KeptProbes } from './probes'
import { reachOf } from './preview-page'
import { dialogSaver, folderSaver } from './saves'
import { loadSettings, saveSettings } from './settings'
import { startupTiming, timeHermes } from './timing'
import { keyringSeal, signInStore, UNSEALED } from './sign-ins'
import { unreadStore, UNREAD_DIR } from './unread'
import { installUpdates } from './self-update'
import { grantsPermission, isAppUrl, openChatWindow, openQuickWindow, openWindow } from './windows'
import { RELEASE_FEED, updateChecker } from './updates'
import { isLoopbackPage } from './web-get'
import { isWebPage } from '../ipc-contract'
import dictionary from '../../dictionaries/en-US-10-2.bdic?asset'

const { HIGHWING_FIXTURE, HIGHWING_FIXTURE_CALLS, HIGHWING_FIXTURE_LATENCY_MS, HIGHWING_RECORD, HIGHWING_OPEN_LOG, HIGHWING_PICK_FILE, HIGHWING_PICK_FILES, HIGHWING_SAVE_DIR, HIGHWING_NOTIFY_LOG, HIGHWING_RELEASE_FEED, HIGHWING_MENU_LOG, HIGHWING_MENU_PICK, HIGHWING_SIGN_IN_MS, HIGHWING_TEST_KEYRING, HIGHWING_TIMING, HIGHWING_TRAY_LOG } = process.env
const fixture = HIGHWING_FIXTURE ? loadFixture(HIGHWING_FIXTURE) : null

const PICTURE_DIALOG: OpenDialogOptions = {
  title: 'Choose a picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
}

async function pictureFile(): Promise<string | null> {
  if (HIGHWING_PICK_FILE) return HIGHWING_PICK_FILE
  const window = BrowserWindow.getFocusedWindow()
  const { canceled, filePaths: [path] } = await (window === null ? dialog.showOpenDialog(PICTURE_DIALOG) : dialog.showOpenDialog(window, PICTURE_DIALOG))
  return canceled ? null : path ?? null
}

/** A far page as ssh brings it: about as long as a dial's own wait. */
const REMOTE_READ_MS = 20_000

const recorded = (dial: Dialer): Dialer => (HIGHWING_RECORD ? recordingDialer(dial, HIGHWING_RECORD) : dial)

const addressesOf = (target: Target) => byKind<readonly GatewayUrl[]>(target, { local: () => [], remote: () => [], ssh: () => [], url: ({ url }) => [url] })
/** Every gateway address a saved server can be reached at, so a sign-in is kept for as long as a way needs it. */
const addressesIn = ({ list }: Servers) => list.flatMap(({ ways }) => ways.flatMap(addressesOf))

async function savedConnection(
  settingsDir: string, opener: Opener, open: (route: Pick<Route, 'dial' | 'call'>, place: string) => Hermes, armIntro: () => Promise<void>, probes: PreferenceStore<KeptProbes>
): Promise<ConnectionOwner> {
  // An installed build takes neither variable: one would keep sign-ins unsealed, the other would cut a real sign-in short.
  const verifying = !app.isPackaged
  const signInMs = verifying && /^[1-9]\d*$/.test(HIGHWING_SIGN_IN_MS ?? '') ? Number(HIGHWING_SIGN_IN_MS) : null
  const keep = signInStore(settingsDir, async () => (verifying && HIGHWING_TEST_KEYRING ? UNSEALED : keyringSeal(safeStorage, process.platform)))
  const gateways = gatewaysByUrl({ keep, browse: opener.browse, ...(signInMs === null ? {} : { signInMs }) })

  const routeOf = (target: Target): Route => {
    const route = byKind<Route>(target, {
      local: () => liveRoute({ probes: probeKeep(probes, 'local') }),
      remote: ({ host }) => remoteRoute(host, { probes: probeKeep(probes, `ssh ${host}`) }),
      ssh: ({ host }) => remoteRoute(host, { probes: probeKeep(probes, `ssh ${host}`) }),
      url: ({ url }) => gateways.route(url)
    })
    return { ...route, dial: recorded(route.dial) }
  }

  const loaded = await loadSettings(settingsDir)
  // A file this build cannot read may name an address, so its sign-in stays until a save replaces the file.
  if (loaded.state === 'saved') await gateways.keepOnly(addressesIn(loaded.servers))
  if (loaded.state === 'none') await gateways.keepOnly([])
  return ownConnection({
    loaded,
    save: async servers => {
      await saveSettings(settingsDir, servers)
      await gateways.keepOnly(addressesIn(servers))
    },
    check: (target, options) => checkTarget(target, { ...options, gateways }),
    routeFor: (server, onPick) => pickedRoute(server, target => ({ target, route: routeOf(target), time: signal => timeWay(target, { signal }) }), onPick),
    newId: () => randomUUID() as ServerId,
    open,
    armIntro
  })
}

let main: BrowserWindow | null = null
const raise = () => {
  if (main !== null) bringForward(main)
}
let quick: QuickEntryOwner | null = null

const links = chatLinks()
// One instance per user-data directory: a second would open a second socket and race the first one's saves.
if (!app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', (_event, argv) => {
  if (asksQuickEntry(argv) && quick?.open()) return
  raise()
  links.holdLatest(argv)
})
app.on('open-url', (event, url) => {
  event.preventDefault()
  links.holdLatest([url])
})
links.holdLatest(process.argv)
// Chromium picks a keyring by the desktop's name, and takes none on a desktop it does not know, even where a Secret Service runs.
if (process.platform === 'linux' && fixture === null && !app.commandLine.hasSwitch('password-store') && hasSecretService(dbusSend(process.env))) {
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret')
}
// A Wayland desktop hands out global shortcuts only through the GlobalShortcuts portal, which Chromium uses only when asked.
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', [app.commandLine.getSwitchValue('enable-features'), 'GlobalShortcutsPortal'].filter(Boolean).join(','))
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)
// Only an installed build claims the scheme: a dev or verify run would point the user's desktop at a build that goes away.
if (app.isPackaged) app.setAsDefaultProtocolClient('highwing')

registerPageSchemes()
seedDictionary(dictionary, app.getPath('sessionData'))

app.whenReady().then(async () => {
  const opener = HIGHWING_OPEN_LOG ? recordingOpener(HIGHWING_OPEN_LOG) : desktopOpener(shell)
  const reach = () => reachOf(owner.setup.get())
  const readRemote = (host: SshHost, path: string) => sshRead(host, path, { deadlineMs: REMOTE_READ_MS, signal: new AbortController().signal })
  const pane = previewPane({ opener, isAppUrl, reach, readRemote })
  const inline = inlinePages({ home: homedir(), reach, readRemote, fetchFile: url => net.fetch(url) })
  session.defaultSession.protocol.handle(INLINE_SCHEME, inline.handle)
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, answer, details) => answer(grantsPermission(details)))
  session.defaultSession.setPermissionCheckHandler((_contents, _permission, _origin, details) => grantsPermission(details))
  const settingsDir = app.getPath('userData')
  const attachments = attachmentStore(join(settingsDir, ATTACHMENTS_DIR), { ...HERMES_LIMITS, ...fixture?.header.attachLimits })
  const drafts = draftStore(join(settingsDir, DRAFTS_DIR))
  const mode = await preferenceStore(settingsDir, MODE)
  const theme = await preferenceStore(settingsDir, THEME)
  const accent = await preferenceStore(settingsDir, ACCENT)
  const sidebarWidth = await preferenceStore(settingsDir, SIDEBAR_WIDTH)
  const sendKey = await preferenceStore(settingsDir, SEND_KEY)
  const showWork = await preferenceStore(settingsDir, SHOW_WORK)
  const spellCheck = await preferenceStore(settingsDir, SPELL_CHECK)
  const linkPreviews = await preferenceStore(settingsDir, LINK_PREVIEWS)
  const followScreen = await preferenceStore(settingsDir, FOLLOW_SCREEN)
  const updateCheck = await preferenceStore(settingsDir, UPDATE_CHECK)
  const snoozes = await preferenceStore(settingsDir, SNOOZES)
  const notices = await preferenceStore(settingsDir, NOTICES)
  const sounds = await preferenceStore(settingsDir, SOUNDS)
  const keyBindings = await preferenceStore(settingsDir, KEY_BINDINGS)
  const intro = await ownIntro(settingsDir)
  const onClose = await preferenceStore(settingsDir, ON_CLOSE)
  const appearance = await preferenceStore(settingsDir, APPEARANCE)
  const quickEntryChoice = await preferenceStore(settingsDir, QUICK_ENTRY)
  nativeTheme.themeSource = theme.get()
  theme.subscribe(source => (nativeTheme.themeSource = source))
  session.defaultSession.setSpellCheckerEnabled(spellCheck.get())
  spellCheck.subscribe(on => session.defaultSession.setSpellCheckerEnabled(on))
  await attachments.sweep(new Set((await drafts.load()).flatMap(draft => draft.attachments.map(held => held.id))))
  const unread = unreadStore(join(settingsDir, UNREAD_DIR))
  const probes = await preferenceStore(settingsDir, PROBES)
  const lastBots = await preferenceStore(settingsDir, LAST_BOTS)
  const mutedBots = await preferenceStore(settingsDir, MUTED_BOTS)
  // Unpackaged Electron reports its own version. The desktop package is the app version.
  const open = ({ dial, call }: Pick<Route, 'dial' | 'call'>, place: string) => openHermes({
    dial, call, client: { name: 'highwing', version }, onPane: pane.ask, uploads: attachments,
    unread: { kept: unread.load(place), keep: next => unread.keep(place, next) },
    muted: { bots: Object.hasOwn(mutedBots.get(), place) ? mutedBots.get()[place] ?? [] : [], keep: bots => mutedBots.set({ ...mutedBots.get(), [place]: bots }) },
    lastBot: { bot: Object.hasOwn(lastBots.get(), place) ? lastBots.get()[place] ?? null : null, keep: bot => lastBots.set({ ...lastBots.get(), [place]: bot }) }
  })
  const pinned = (held: NonNullable<typeof fixture>) => {
    const dial = scriptedDialer(held, {
      timing: 'recorded', latencyMs: fixtureLatency(HIGHWING_FIXTURE_LATENCY_MS),
      ...(HIGHWING_FIXTURE_CALLS ? { onReceived: (frame: unknown) => appendFileSync(HIGHWING_FIXTURE_CALLS, `${JSON.stringify(maskedFrame(frame))}\n`) } : {})
    })
    const call = fixtureCall({ ...held.header, registry: dial.registry }, dial.rules, HIGHWING_FIXTURE_CALLS ? frame => appendFileSync(HIGHWING_FIXTURE_CALLS, `${JSON.stringify(frame)}\n`) : undefined)
    return pinnedConnection(open({ dial, call }, 'fixture'), call, fixtureTranscribe(held.header.transcribe), fixtureDownload(held.header.files, held.header.chats))
  }
  const owner = fixture
    ? pinned(fixture)
    : await savedConnection(settingsDir, opener, open, intro.armIntro, probes)
  // Node's clock starts once Electron has started Node, about 90 ms after the process on Linux, so each mark leaves that out.
  const mark = HIGHWING_TIMING ? startupTiming(() => performance.now(), line => console.log(line)) : null
  if (mark !== null && owner.hermes !== null) timeHermes(owner.hermes, mark)
  pane.follow(owner.setup)
  const pictureDeps = { choose: pictureFile, read: readHead, set: (bot: BotId, data: string) => owner.run({ do: 'setBotPicture', bot, data }) }
  const sources = desktopSources({ dialog, clipboard, focused: () => BrowserWindow.getFocusedWindow() }, HIGHWING_PICK_FILES)
  const images = imageLoader(fixture ? fixtureImageDeps(fixture.header.media) : desktopImageDeps(net))
  const saver = HIGHWING_SAVE_DIR ? folderSaver(HIGHWING_SAVE_DIR) : dialogSaver(dialog, () => app.getPath('downloads'))
  const recorder = HIGHWING_NOTIFY_LOG ? recordingNotifier(HIGHWING_NOTIFY_LOG) : null
  // Electron's App types only its own events, so the verify run's press event is registered on it as a plain emitter.
  if (recorder !== null) (app as NodeJS.EventEmitter).on(NOTICE_PRESS, recorder.press).on(NOTICE_CLICK, recorder.click)
  const notifier = recorder ?? desktopNotifier(Notification, () => sounds.get().muted)
  // Only the Windows installer can replace the app's own files.
  const way = app.isPackaged && process.platform === 'win32' ? 'installer' : 'pacman'
  const checker = updateChecker({
    running: version, way, feedUrl: HIGHWING_RELEASE_FEED || RELEASE_FEED, enabled: updateCheck,
    fetch: (url, init) => net.fetch(url, init),
    clock: { after: (ms, run) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) } }
  })
  // Loaded only when a release turns up, so no other build parses the updater or lets it patch fs.
  const installer = way === 'installer' ? installUpdates(() => import('electron-updater').then(({ NsisUpdater }) => new NsisUpdater()), checker, updateCheck, () => app.quit()) : null
  const updates: Updates = installer === null ? { ...checker, install: () => false } : { ...installer, check: checker.check }
  const toasts = toastShelf()
  const cues = feed(0)
  const chatCovered = feed(false)
  const recordCue = HIGHWING_NOTIFY_LOG ? recordingCue(HIGHWING_NOTIFY_LOG) : null
  const menus = HIGHWING_MENU_LOG ? recordingMenus(HIGHWING_MENU_LOG, HIGHWING_MENU_PICK) : desktopMenus(Menu)
  const chats = chatWindows(chat => openChatWindow(opener, menus, chat))
  const entry = quickEntry({
    store: quickEntryChoice, keys: globalShortcut, command: quickCommand(process.platform, process.execPath),
    build: () => openQuickWindow(opener, menus), sent: offerChat({ owner, notifier, raise })
  })
  quick = entry
  const stopQuick = entry.serve(ipcMain)
  const served = serveWindows(
    owner, ipcMain, isAppUrl, opener, images, drafts, pane, { pick: (bot, live) => pickPicture(pictureDeps, bot, live), choose: () => choosePicture(pictureDeps) },
    { store: attachments, sources }, saver, ownLibrary({ owner, pane, saver }), { mode, theme, accent, sidebarWidth, sendKey, showWork, spellCheck, linkPreviews, followScreen, quickEntry: entry, updateCheck, snoozes, notices, sounds, keyBindings, onClose, appearance }, intro,
    pluginCatalog(fixture ? fixtureCatalogDeps(fixture.header.pluginCatalog) : desktopCatalogDeps(net)), inline,
    { toasts, cue: cues, chatCovered, test: () => testNotice({ notifier, raise }) }, updates, chats,
    linkCards(desktopLinkCardDeps(net, fixture ? isLoopbackPage : isWebPage, linkPreviews.get)),
    desktopImageClipboard({ clipboard, nativeImage, ClipboardItem })
  )
  const stopScreen = serveScreen(owner, ipcMain, isAppUrl)
  const stopNotices = notify(owner, intro.intro, {
    notifier,
    toasts,
    focused: () => main !== null && !main.isDestroyed() && main.isFocused(),
    chatCovered: () => chatCovered.get(),
    focusedChat: chats.focused,
    raise,
    notices: () => notices.get(),
    sounds: () => sounds.get(),
    cue: cue => {
      cues.set(cues.get() + 1)
      recordCue?.(cue)
    }
  })
  const window = openWindow(opener, pane, menus)
  main = window
  window.once('closed', chats.closeAll)
  window.once('closed', entry.close)
  if (asksQuickEntry(process.argv)) entry.open()
  const stopChats = closeOnNewConnection(owner.setup, chats)
  if (mark !== null) window.once('ready-to-show', () => mark('window'))
  const stopTray = installTray(window, owner, onClose, raise, HIGHWING_TRAY_LOG)
  const stopLinks = links.serve(owner, intro.intro, raise)
  const stopRefresh = refreshBotsOnFocus(app, owner)
  let closed: Promise<void> | null = null
  const close = () => (closed ??= (installer?.holdForQuit(), stopChats(), chats.closeAll(), stopQuick(), entry.close(), served.dispose(), stopScreen(), stopNotices(), stopLinks(), stopRefresh(), stopTray(), checker.dispose(), Promise.all([owner.close(), drafts.settled(), unread.settled(), mode.settled(), theme.settled(), accent.settled(), sidebarWidth.settled(), sendKey.settled(), showWork.settled(), spellCheck.settled(), linkPreviews.settled(), followScreen.settled(), updateCheck.settled(), snoozes.settled(), notices.settled(), sounds.settled(), keyBindings.settled(), onClose.settled(), appearance.settled(), quickEntryChoice.settled(), intro.settled(), probes.settled(), lastBots.settled(), mutedBots.settled()]).then(() => {})))
  app.on('window-all-closed', () => void close().finally(() => app.quit()))
  // A quit from the menu or the session never emits window-all-closed, and a check or an attach still running would outlive the app.
  // Electron does not wait for a will-quit listener, so the quit is held until a draft or a preference still being written is on disk.
  // With nothing left to write, close() settles in the microtasks Electron runs before the will-quit emit returns. Electron still
  // counts itself as quitting then and ignores app.quit(), so the quit waits for the next task.
  let settled = false
  app.on('will-quit', event => {
    if (settled) return
    event.preventDefault()
    void close().finally(() => {
      settled = true
      installer?.installOnQuit()
      setImmediate(() => app.quit())
    })
  })
})
