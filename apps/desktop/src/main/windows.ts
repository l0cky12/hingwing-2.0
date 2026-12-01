import { BrowserWindow, nativeTheme } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isWebLink, poppedQuery, type PoppedChat } from '../ipc-contract'
import { attachContextMenu, type ShowMenu } from './context-menu'
import type { Opener } from './files'
import { INLINE_SCHEME } from './inline-page'
import type { PreviewPane } from './preview'
import type { Place, WindowPlaces } from './window-places'

const INDEX_HTML = join(import.meta.dirname, '../renderer/index.html')
const DEV_URL = process.env.ELECTRON_RENDERER_URL

export const isAppUrl = (url: string) => {
  const page = url.split(/[?#]/)[0]
  return DEV_URL ? page === new URL(DEV_URL).href : page === pathToFileURL(INDEX_HTML).href
}

const FRAME_SCHEMES: ReadonlySet<string> = new Set([`${INLINE_SCHEME}:`, 'about:'])

/** A frame inside the window loads a page the thread draws, or an `about:` document such as a code block's preview, and nothing else. */
export const frameMayLoad = (url: string): boolean => FRAME_SCHEMES.has(URL.parse(url)?.protocol ?? '')

/** A page the thread draws asks from a frame, and is refused. The window's own document keeps what Electron grants it. */
export const grantsPermission = ({ isMainFrame }: { readonly isMainFrame: boolean }): boolean => isMainFrame

/** The content size design C was drawn and reviewed at. */
const DESIGN_SIZE = { width: 1180, height: 860 } as const

const APP_CSS_PAPER = { light: '#F7F7F8', dark: '#15161A' } as const
const paper = () => APP_CSS_PAPER[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']

const CHAT_SIZE = { width: 760, height: DESIGN_SIZE.height } as const

/** `place`: where the window opens, or null for `size` where the window system puts it. */
function appWindow(opener: Pick<Opener, 'browse'>, show: ShowMenu, size: { readonly width: number; readonly height: number }, place: Place | null, onTop = false): BrowserWindow {
  const window = new BrowserWindow({
    ...(place === null ? { ...size, useContentSize: true } : place.box), show: place?.maximized !== true, alwaysOnTop: onTop,
    title: 'Highwing', backgroundColor: paper(),
    webPreferences: { preload: join(import.meta.dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true }
  })
  // Hidden rather than removed, so the default menu's keys such as Ctrl+Q still work. The window was sized with the bar, so it is put back to its size.
  window.setMenuBarVisibility(false)
  if (place === null) window.setContentSize(size.width, size.height)
  else window.setBounds(place.box)
  if (place?.maximized === true) {
    window.maximize()
    window.show()
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebLink(url)) void opener.browse(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-frame-navigate', event => {
    if (!event.isMainFrame && !frameMayLoad(event.url)) event.preventDefault()
  })
  const repaint = () => window.setBackgroundColor(paper())
  nativeTheme.on('updated', repaint)
  window.once('closed', () => nativeTheme.off('updated', repaint))
  attachContextMenu(window, show)
  return window
}

function load(window: BrowserWindow, query: Record<string, string>): void {
  if (DEV_URL) {
    const url = new URL(DEV_URL)
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
    void window.loadURL(url.href)
  } else void window.loadFile(INDEX_HTML, { query })
}

export function openWindow(opener: Pick<Opener, 'browse'>, pane: Pick<PreviewPane, 'attach'>, show: ShowMenu, places: WindowPlaces): BrowserWindow {
  const window = appWindow(opener, show, DESIGN_SIZE, places.placeFor('main'))
  places.follow(window, 'main')
  pane.attach(window)
  load(window, {})
  return window
}

/** The preview pane stays with the main window, so a chat's own window draws none. */
export function openChatWindow(opener: Pick<Opener, 'browse'>, show: ShowMenu, places: WindowPlaces, chat: PoppedChat, onTop: boolean): BrowserWindow {
  const window = appWindow(opener, show, CHAT_SIZE, places.placeFor('chat'), onTop)
  places.follow(window, 'chat')
  load(window, poppedQuery(chat))
  return window
}
