import { BrowserWindow, nativeTheme } from 'electron'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isWebLink, poppedQuery, type PoppedChat } from '../ipc-contract'
import { attachContextMenu, type ShowMenu } from './context-menu'
import type { Opener } from './files'
import { INLINE_SCHEME } from './inline-page'
import type { PreviewPane } from './preview'

const DEV_URL = process.env.ELECTRON_RENDERER_URL
const APP_PAGE = DEV_URL ? new URL(DEV_URL) : pathToFileURL(join(import.meta.dirname, '../renderer/index.html'))

const pathOf = (url: URL): string | null => {
  try {
    return fileURLToPath(url)
  } catch {
    return null
  }
}

/** Whether a frame's URL is `page`, whatever its query or hash. File URLs are compared as paths: Chromium writes `[`, `]` and `%` in a folder name differently from `pathToFileURL`. */
export const isPage = (page: URL) => (url: string): boolean => {
  const frame = URL.parse(url)
  if (frame === null || frame.protocol !== page.protocol) return false
  if (frame.protocol === 'file:') {
    const path = pathOf(frame)
    return path !== null && path === pathOf(page)
  }
  frame.search = ''
  frame.hash = ''
  return frame.href === page.href
}

export const isAppUrl = isPage(APP_PAGE)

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

function appWindow(opener: Pick<Opener, 'browse'>, show: ShowMenu, size: { readonly width: number; readonly height: number }): BrowserWindow {
  const window = new BrowserWindow({
    ...size, useContentSize: true,
    title: 'Highwing', backgroundColor: paper(),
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

/** Not `loadFile`: it leaves a `%` in the folder name unescaped, so a folder such as `a%41b` loads `aAb`. */
function load(window: BrowserWindow, query: Record<string, string>): void {
  const url = new URL(APP_PAGE)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  void window.loadURL(url.href)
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
