import type { CommandOutcome, LibraryItem } from '@highwing/hermes/domain'
import { useEffect, useState } from 'react'
import { LibraryList } from '../../bots/Library'
import { libraryRowOf, type LibraryRow, type LibraryView } from '../../bots/library-view'
import { TIME_ZONE } from '../../chat/wake'
import { run, useTopic } from '../../store'
import type { PanelChat, PanelTab } from '../tabs'

type Said = { readonly words: string; readonly tone: 'status' | 'alert' }

function viewOf(read: CommandOutcome<readonly LibraryItem[]> | null): LibraryView {
  if (read === null) return { state: 'loading' }
  if (!read.ok) return { state: 'refused', message: read.refusal.message }
  if (read.value.length === 0) return { state: 'empty', hint: "This chat hasn't made a file, an image or a link yet.", reached: null, older: false }
  const clock = { now: Date.now(), timeZone: TIME_ZONE }
  return { state: 'listed', rows: read.value.map(item => libraryRowOf(item, clock)), reached: null, older: false }
}

/** The files, images and links the open chat made, newest first, read again as each turn settles. A name opens it in the preview pane, and a file can be saved. */
function InThisChat({ chat: { bot, sessionId } }: { readonly chat: PanelChat }) {
  const [read, setRead] = useState<CommandOutcome<readonly LibraryItem[]> | null>(null)
  const [said, setSaid] = useState<Said | null>(null)
  const [busy, setBusy] = useState<LibraryRow['id'] | null>(null)
  const settled = useTopic(sessionId === null ? null : `session:${sessionId}`)?.history.length ?? 0
  useEffect(() => {
    if (bot === null || sessionId === null) return
    let current = true
    void run({ do: 'readChatLibrary', bot, chat: sessionId }).then(outcome => { if (current) setRead(outcome) })
    return () => { current = false }
  }, [bot, sessionId, settled])
  if (bot === null) return null

  const open = async (row: LibraryRow) => {
    setSaid(null)
    const outcome = await run({ do: 'previewLibraryItem', bot, id: row.id })
    if (!outcome.ok) setSaid({ words: outcome.refusal.message, tone: 'alert' })
  }
  const save = async (row: LibraryRow) => {
    setSaid(null)
    setBusy(row.id)
    const outcome = await run({ do: 'saveLibraryItem', bot, id: row.id })
    setBusy(null)
    if (!outcome.ok) setSaid({ words: outcome.refusal.message, tone: 'alert' })
    else if (outcome.value !== null) setSaid({ words: `Saved ${row.name} to ${outcome.value}.`, tone: 'status' })
  }
  return (
    <>
      {said === null ? null : <p className={said.tone === 'alert' ? 'library-note library-refused' : 'library-note'} role={said.tone}>{said.words}</p>}
      <LibraryList view={viewOf(read)} busy={busy} onOpen={row => void open(row)} onSave={row => void save(row)} onOlder={() => {}} />
    </>
  )
}

export const tab: PanelTab = {
  id: 'in-this-chat',
  label: 'In this chat',
  order: 10,
  applies: chat => chat.bot !== null && chat.sessionId !== null,
  View: InThisChat
}
