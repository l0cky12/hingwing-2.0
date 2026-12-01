import { shownChat, type AvatarTone, type SessionId, type Shown, type ShownGroup, type Target } from '@highwing/hermes/domain'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { appearanceStyle, type Appearance } from '../appearance'
import { introInFront } from '../intro'
import { isSettingsChord, isShortcut } from './keys'
import { epochOf, type Accent, type Mode, type SidebarWidth, type Theme } from '../ipc-contract'
import { BotPicker } from './bots/BotPicker'
import { BotsSidebar } from './bots/Bots'
import { useRetryPicturesOnceOnline } from './bots/pictures'
import { ChatsSidebar, DraftSweep } from './chats/Chats'
import { Chat } from './chat/Chat'
import { TypesetMath } from './chat/text'
import { GroupPane } from './groups/GroupPane'
import { accentTone, toneOfBot } from './chrome/accent'
import { Banner, TopBar } from './chrome/Chrome'
import { UpdateNotice } from './chrome/UpdateNotice'
import { HermesFoot } from './chrome/HermesFoot'
import { ModeToggle } from './chrome/ModeSwitch'
import { NewChatButton, SearchField } from './chrome/SidebarHead'
import { composerBox, Shortcuts } from './chrome/Shortcuts'
import { ShortcutSheet } from './chrome/ShortcutSheet'
import { Toasts } from './chrome/Toasts'
import { CuePlayer } from './cues'
import { Preview } from './preview/Preview'
import { Composer } from './composer/Composer'
import { showComputer, useComputerShown } from './computer/computer-model'
import { ComputerView, ScreenButton, ScreenPassword } from './computer/Computer'
import { ScreenFollower } from './computer/Follow'
import { Connectors, ConnectorsButton } from './apps/Connectors'
import { Palette, paletteFrom, type Opened } from './palette/Palette'
import { Tasks } from './tasks/Tasks'
import { screenOf, type CardSetup } from './setup/screens'
import { Settings } from './setup/Settings'
import { Intro } from './setup/Intro'
import { FirstRun, Saved } from './setup/Setup'
import { Epoch, run, useTopic } from './store'
import { takeDraft } from './composer/drafts'

const NO_CHAT = async () => ({ ok: false, refusal: { kind: 'rejected', message: 'There is no chat to send to.' } }) as const

function samePaneOnFirstMessage(shown: Shown | ShownGroup): string {
  switch (shown.kind) {
    case 'bot': return `bot:${shown.bot}`
    case 'new': return `new:${shown.draftId}`
    case 'chat': return `chat:${shown.sessionId}`
    case 'branch': return `branch:${shown.sessionId}`
    case 'run': return `run:${shown.sessionId}`
    case 'group': return `group:${shown.group}`
  }
}

/** Takes each chat a window of its own gives back: its draft at once, and the focus into the message box once the chat shows. */
function Handoffs(): null {
  const handoff = useTopic('handoff')
  const open = useTopic('open')
  const seen = useRef<number | null>(null)
  const focusFor = useRef<SessionId | null>(null)
  useEffect(() => {
    if (handoff === undefined) return
    if (seen.current !== null && handoff !== null && handoff.count > seen.current) {
      takeDraft(handoff.draft)
      focusFor.current = handoff.sessionId
    }
    seen.current = handoff?.count ?? 0
  }, [handoff])
  useEffect(() => {
    if (focusFor.current === null || shownChat(open)?.sessionId !== focusFor.current) return
    focusFor.current = null
    composerBox()?.focus()
  }, [open, handoff])
  return null
}

function OpenPane() {
  const open = useTopic('open')
  const shown = open?.shown ?? null
  const missing = open?.missing != null
  const screen = useTopic('screen')?.screen ?? null
  const main = useMemo(() => ({ screen }), [screen])
  if (shown === null) return <><main id="scroll" /><Composer slot={null} missing={missing} canSend={false} canAttach={false} showStop={false} onSend={NO_CHAT} onStop={() => {}} onInput={() => {}} /></>
  const key = samePaneOnFirstMessage(shown)
  return shown.kind === 'group' ? <GroupPane key={key} shown={shown} missing={missing} /> : <Chat key={key} chat={shown} missing={missing} main={main} />
}

function ChatScreen({ target }: { readonly target: Target | null }) {
  const link = useTopic('link')
  useRetryPicturesOnceOnline(link?.state === 'online')
  return (
    <>
      <div className="top">
        <TopBar target={target} />
        {link !== undefined && <Banner link={link} target={target} />}
        <UpdateNotice />
      </div>
      <OpenPane />
    </>
  )
}

function useSwitchModeKeepingFocus(mode: Mode) {
  const root = useRef<HTMLDivElement>(null)
  const toggleUnmountedWithItsColumn = useRef(false)
  useLayoutEffect(() => {
    if (!toggleUnmountedWithItsColumn.current) return
    toggleUnmountedWithItsColumn.current = false
    if (document.activeElement === document.body) root.current?.querySelector<HTMLButtonElement>('.mode-toggle')?.focus()
  }, [mode])
  const pick = (next: Mode) => {
    toggleUnmountedWithItsColumn.current = true
    void run({ do: 'setMode', mode: next })
  }
  return { root, pick }
}

const canHoldFocus = (element: Element | null): element is HTMLElement =>
  element instanceof HTMLElement && element !== document.body && element.isConnected && element.closest('[hidden]') === null
  && element.checkVisibility() && !element.matches(':disabled')

function useCloseSettings(shown: boolean) {
  const settingsButton = useRef<HTMLButtonElement>(null)
  const opener = useRef<Element | null>(null)
  const closing = useRef(false)
  useEffect(() => {
    if (shown) return
    // Settings' heading takes focus while this listener is still on, and is not what opened it.
    const note = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest('.settings-layer') === null) opener.current = event.target
    }
    window.addEventListener('focusin', note)
    return () => window.removeEventListener('focusin', note)
  }, [shown])
  useLayoutEffect(() => {
    if (shown || !closing.current) return
    closing.current = false
    const back = opener.current
    const button = settingsButton.current
    if (canHoldFocus(back)) back.focus()
    else if (button?.checkVisibility() === true) button.focus()
    else composerBox()?.focus()
  }, [shown])
  const close = useCallback(() => {
    closing.current = true
    void run({ do: 'keepTarget' }).then(outcome => {
      if (!outcome.ok) closing.current = false
    })
  }, [])
  return { settingsButton, close }
}

interface ChatWindowProps {
  readonly hidden: boolean
  readonly settings: CardSetup | null
  readonly target: Target | null
  readonly mode: Mode
  readonly theme: Theme
  readonly accent: Accent
  readonly width: SidebarWidth
  readonly onSearch: () => void
}

function useSettingsChord(target: Target | null, settingsOpen: boolean) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSettingsChord(event) || target === null || settingsOpen || document.querySelector('dialog:modal') !== null) return
      event.preventDefault()
      void run({ do: 'editTarget' })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [target, settingsOpen])
}

const FALLBACKS = ['.settings .change', '.settings > h2', '.composer textarea']
const fallbackFocus = () => FALLBACKS.map(selector => document.querySelector(selector)).find(canHoldFocus) ?? null

type Aside = { readonly at: 'tasks' } | { readonly at: 'connectors'; readonly back: Element | null }

function useAside(pane: string | null, keys: boolean) {
  const [aside, setAside] = useState<Aside | null>(null)
  const restore = useRef<Element | null | undefined>(undefined)
  useEffect(() => setAside(null), [pane])
  useLayoutEffect(() => {
    if (aside !== null || restore.current === undefined) return
    const back = restore.current
    restore.current = undefined
    const held = canHoldFocus(back) ? back : fallbackFocus()
    held?.focus()
  }, [aside])
  const openConnectors = useCallback(() => setAside(held => (held?.at === 'connectors' ? held : { at: 'connectors', back: document.activeElement })), [])
  const close = useCallback(() => {
    restore.current = aside?.at === 'connectors' ? aside.back : undefined
    setAside(null)
  }, [aside])
  useEffect(() => {
    if (!keys) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isShortcut(event, 'apps') || document.querySelector('dialog:modal') !== null) return
      event.preventDefault()
      if (event.repeat) return
      if (aside?.at === 'connectors') close()
      else openConnectors()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [keys, aside, close, openConnectors])
  return { aside, openTasks: useCallback(() => setAside({ at: 'tasks' }), []), openConnectors, close }
}

function useReportCoveredChat() {
  const screen = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = screen.current
    if (element === null) return
    let reported: boolean | null = null
    const report = () => {
      const covered = !element.checkVisibility()
      if (covered === reported) return
      reported = covered
      void run({ do: 'coverChat', covered })
    }
    // A box that is never drawn may get no first callback.
    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return screen
}

function ChatWindow({ hidden, settings, target, mode, theme, accent, width, onSearch }: ChatWindowProps) {
  const preview = useTopic('preview')
  const screen = useTopic('screen')
  useAccentOnRoot(accentTone(accent, toneOfBot(useTopic('bots'), shownChat(useTopic('open'))?.bot ?? null)))
  useSettingsChord(target, settings !== null)
  const { root, pick } = useSwitchModeKeepingFocus(mode)
  const chat = useReportCoveredChat()
  const { settingsButton, close } = useCloseSettings(settings !== null)
  const [sheet, setSheet] = useState<{ readonly back: Element | null } | null>(null)
  const openSheet = useCallback(() => setSheet(held => held ?? { back: document.activeElement }), [])
  const shown = useTopic('open')?.shown ?? null
  const { aside, openTasks: showTasks, openConnectors, close: closeAside } = useAside(shown === null ? null : samePaneOnFirstMessage(shown), !hidden && settings === null)
  const settingsOpen = settings !== null
  const openTasks = useCallback(() => {
    if (!settingsOpen && !hidden) showTasks()
  }, [settingsOpen, hidden, showTasks])
  const foot = <div className="account"><HermesFoot target={target} ref={settingsButton} /><ConnectorsButton onOpen={openConnectors} /><ScreenButton /><ModeToggle mode={mode} onPick={pick} /></div>
  const previewed = preview?.state === 'open' ? preview.address : null
  useEffect(() => {
    if (previewed !== null) showComputer(false)
  }, [previewed])
  const covered = settings !== null || aside !== null
  const computer = useComputerShown() && !covered ? screen ?? null : null
  const paned = (preview?.state === 'open' || computer !== null) && !covered
  const compact = mode === 'bots' && width === 'compact'
  // Settings floats over the window, which stays mounted and inert, so the chat keeps its scroll and draft.
  // The sheet sits outside the window because Ctrl+/ can open it over Settings, and a dialog in an inert window is inert.
  return (
    <>
      <div ref={root} className="window" hidden={hidden} inert={settings !== null} data-preview={paned ? (computer === null && preview?.state === 'open' ? preview.layout : 'beside') : undefined} data-compact={compact || undefined}>
        {mode === 'bots' && <BotsSidebar head={<NewChatButton />} compact={compact} foot={foot} />}
        {mode === 'chats' && <ChatsSidebar head={<><SearchField onSearch={onSearch} /><NewChatButton /><BotPicker /></>} foot={foot} />}
        <div key="screen" ref={chat} className="screen" hidden={aside !== null && settings === null}>
          <ChatScreen target={target} />
        </div>
        {aside?.at === 'tasks' && settings === null && <Tasks onClose={closeAside} />}
        {aside?.at === 'connectors' && settings === null && <Connectors onClose={closeAside} />}
        <DraftSweep />
        <Shortcuts onSheet={openSheet} onTasks={openTasks} />
        {computer !== null ? <ComputerView view={computer} /> : paned && preview?.state === 'open' && <Preview preview={preview} />}
      </div>
      {settings !== null && (
        <div className="settings-layer" hidden={hidden}>
          <Settings setup={settings} mode={mode} theme={theme} accent={accent} onRequestClose={close} />
        </div>
      )}
      {sheet !== null && <ShortcutSheet back={sheet.back} onClose={() => setSheet(null)} />}
      <ScreenPassword />
      <ScreenFollower />
    </>
  )
}

/** On the root, so the palette, dialogs portaled to the body and the diagrams' palette all take the accent. */
export function useAccentOnRoot(tone: AvatarTone | null) {
  useLayoutEffect(() => {
    if (tone === null) return
    document.documentElement.dataset.accent = tone
    return () => { delete document.documentElement.dataset.accent }
  }, [tone])
}

export function useAppearance(appearance: Appearance | undefined) {
  useLayoutEffect(() => {
    if (appearance === undefined) return
    const { style } = document.documentElement
    for (const [property, value] of Object.entries(appearanceStyle(appearance))) style.setProperty(property, value)
  }, [appearance])
}

export function App() {
  const setup = useTopic('setup')
  const mode = useTopic('mode')
  const theme = useTopic('theme')
  const accent = useTopic('accent')
  const width = useTopic('sidebarWidth')
  const intro = useTopic('intro')
  const appearance = useTopic('appearance')
  useAppearance(appearance)
  const [palette, setPalette] = useState<Opened | null>(null)
  const search = useCallback(() => setPalette(held => held ?? paletteFrom(document.activeElement)), [])
  if (setup === undefined || mode === undefined || theme === undefined || accent === undefined || width === undefined || intro === undefined || appearance === undefined) return null
  const screen = screenOf(setup)
  const live = setup.at === 'pinned' ? null : setup.live
  const cover = introInFront(setup, intro)
  return (
    <TypesetMath value={appearance.math}>
      {(setup.at === 'pinned' || live !== null) && (
        <Epoch value={epochOf(setup)}>
          <ChatWindow key={epochOf(setup)} hidden={screen.show === 'saved' || cover} settings={screen.show === 'settings' ? screen.setup : null} target={live?.target ?? null} mode={mode} theme={theme} accent={accent} width={width} onSearch={search} />
          <Handoffs key={epochOf(setup)} />
          {/* Outside the window a new connection remounts, so a pick main refused for the old one comes back over the new one. */}
          {screen.show !== 'saved' && !cover && <Palette target={live?.target ?? null} settingsOpen={screen.show === 'settings'} opened={palette} onOpened={setPalette} />}
        </Epoch>
      )}
      {screen.show === 'first-run' && <FirstRun setup={screen.setup} />}
      {cover && live !== null && <Intro target={live.target} />}
      {screen.show === 'saved' && !cover && <Saved target={screen.live.target} />}
      <Toasts />
      <CuePlayer />
    </TypesetMath>
  )
}
