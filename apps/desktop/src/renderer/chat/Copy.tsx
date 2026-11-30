import { fieldId } from '@highwing/thread'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../chrome/icons'

const SHOWN_MS = 2000

const WORDS = { copied: 'Copied', failed: 'Couldn’t copy' } as const

export function useCopy(): { readonly said: string | null; readonly copy: (text: string) => void } {
  const [outcome, setOutcome] = useState<keyof typeof WORDS | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const show = (next: keyof typeof WORDS) => {
    setOutcome(next)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOutcome(null), SHOWN_MS)
  }
  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(() => show('copied'), () => show('failed'))
  }
  return { said: outcome === null ? null : WORDS[outcome], copy }
}

export function CopyButton({ text, name }: { readonly text: string; readonly name: string }) {
  const { said, copy } = useCopy()
  return (
    <>
      <button type="button" className={said === null ? 'copy' : 'copy shown'} aria-label={name} onClick={() => copy(text)}>
        {said ?? 'Copy'}
      </button>
      <span className="sr" aria-live="polite">{said ?? ''}</span>
    </>
  )
}

/** `inRow` draws it as a button of a message's action row, with the row's tooltip in place of the native one. */
export function CopyIcon({ text, name, inRow = false }: { readonly text: string; readonly name: string; readonly inRow?: boolean }) {
  const { said, copy } = useCopy()
  return (
    <>
      <button type="button" className={`${inRow ? 'act' : 'copy icon'}${said === null ? '' : ' shown'}`} aria-label={name} title={inRow ? undefined : name} onClick={() => copy(text)}>
        {said === null ? <Icon name="copy" /> : <><Icon name="check" />{said}</>}
      </button>
      <span className="sr" aria-live="polite">{said ?? ''}</span>
    </>
  )
}

export function Command({ nodeKey, command }: { readonly nodeKey: string; readonly command: string }) {
  return <div className="copyable"><pre data-find={fieldId(nodeKey, 'command')}>{command}</pre><CopyButton text={command} name="Copy command" /></div>
}
