import { BrowserWindow, nativeTheme, type BrowserWindowConstructorOptions } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isWebLink, poppedQuery, QUICK_QUERY, type PoppedChat } from '../ipc-contract'
import { attachContextMenu, type ShowMenu } from './context-menu'
import type { Opener } from './files'
import { INLINE_SCHEME } from './inline-page'
import type { PreviewPane } from './preview'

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

function appWindow(opener: Pick<Opener, 'browse'>, show: ShowMenu, size: { readonly width: number; readonly height: number }, options: BrowserWindowConstructorOptions = {}): BrowserWindow {
  const window = new BrowserWindow({
    ...size, useContentSize: true,
    title: 'Highwing', backgroundColor: paper(),
    ...options,
    webPreferences: { preload: join(import.meta.dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true }
  })
  // Hidden rather than removed, so the default menu's keys such as Ctrl+Q still work. The window was sized with the bar, so its content is put back to its size.
  window.setMenuBarVisibility(false)
  window.setContentSize(size.width, size.height)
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

export function openWindow(opener: Pick<Opener, 'browse'>, pane: Pick<PreviewPane, 'attach'>, show: ShowMenu): BrowserWindow {
  const window = appWindow(opener, show, DESIGN_SIZE)
  pane.attach(window)
  load(window, {})
  return window
}

/** The preview pane stays with the main window, so a chat's own window draws none. */
export function openChatWindow(opener: Pick<Opener, 'browse'>, show: ShowMenu, chat: PoppedChat): BrowserWindow {
  const window = appWindow(opener, show, CHAT_SIZE)
  load(window, poppedQuery(chat))
  return window
}

const QUICK_SIZE = { width: 600, height: 210 } as const

/** The quick entry box: over every other app and out of the taskbar. A fixed size makes a tiling desktop float it rather than tile it. */
export function openQuickWindow(opener: Pick<Opener, 'browse'>, show: ShowMenu): BrowserWindow {
  const window = appWindow(opener, show, QUICK_SIZE, {
    title: 'Quick entry', frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false
  })
  load(window, QUICK_QUERY)
  return window
}
