import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { composerBox } from './chrome/Shortcuts'
import { addToNewChat, useDraft } from './composer/drafts'
import { linkPlace } from './new-chat'
import { run, useTopic } from './store'

const NEW_SLOT = { key: 'new', bot: null } as const
/** The newest ask this window took. Kept outside the component, which a new connection remounts before main hears the take. */
let taken = 0

function caretAtEnd() {
  const box = composerBox()
  box?.focus()
  box?.setSelectionRange(box.value.length, box.value.length)
}

function SendDialog({ onCancel, onSend }: { readonly onCancel: () => void; readonly onSend: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const textId = useId()
  const text = useDraft(NEW_SLOT)
  useLayoutEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal()
  }, [])
  // Nothing behind a modal dialog takes focus, so it closes before the composer is focused or sends.
  const closeThen = (then: () => void) => {
    dialog.current?.close()
    then()
  }
  return (
    <dialog
      ref={dialog} className="remove link-send" aria-labelledby={titleId} aria-describedby={textId}
      onCancel={event => { event.preventDefault(); closeThen(onCancel) }}
    >
      <p id={titleId} className="remove-count">Send this message?</p>
      <p className="link-send-why">A link asked Highwing to send it.</p>
      <p id={textId} className="link-send-text">{text}</p>
      <div className="remove-choices">
        <button type="button" onClick={() => closeThen(onCancel)}>Cancel</button>
        <button type="button" className="primary" onClick={() => closeThen(onSend)}>Send</button>
      </div>
    </dialog>
  )
}

/**
 * Opens the new chat a `highwing://new` link asks for, with its text after any draft the new chat has. A link that asks to send
 * gets a dialog, and only its Send sends, through the composer as a press of its own Send would.
 */
export function NewChatLinks() {
  const ask = useTopic('newChat') ?? null
  const bots = useTopic('bots')
  const open = useTopic('open')
  const titles = useRef(new Map<string, string>())
  const [opening, setOpening] = useState<{ readonly draftId: string; readonly send: boolean } | null>(null)
  const [asking, setAsking] = useState(false)

  useEffect(() => {
    if (ask === null || open === undefined || ask.id <= taken) return
    const place = linkPlace(ask, bots, open)
    if (place.at === 'wait') return
    taken = ask.id
    void run({ do: 'takeNewChat', id: ask.id, botMissing: place.at === 'missing' })
    if (place.at === 'missing') return
    const draftId = place.draftId ?? crypto.randomUUID()
    if (ask.text !== '') addToNewChat(place.bot, ask.text)
    if (ask.title !== null) titles.current.set(draftId, ask.title)
    setAsking(false)
    setOpening({ draftId, send: ask.send && ask.text !== '' })
    void run({ do: 'open', ref: { kind: 'new', bot: place.bot, draftId } })
  }, [ask, bots, open])

  const shown = open?.shown ?? null
  useEffect(() => {
    if (opening === null || shown?.kind !== 'new' || shown.draftId !== opening.draftId) return
    setOpening(null)
    caretAtEnd()
    if (opening.send) setAsking(true)
  }, [opening, shown])

  useEffect(() => {
    if (shown?.kind !== 'new' || shown.sessionId === null) return
    const title = titles.current.get(shown.draftId)
    if (title === undefined) return
    titles.current.delete(shown.draftId)
    void run({ do: 'rename', sessionId: shown.sessionId, title })
  }, [shown])

  if (!asking) return null
  const cancel = () => {
    setAsking(false)
    caretAtEnd()
  }
  const send = () => {
    setAsking(false)
    composerBox()?.form?.requestSubmit()
  }
  return <SendDialog onCancel={cancel} onSend={send} />
}
