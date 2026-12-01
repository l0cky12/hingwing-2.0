import type { ReactNode } from 'react'
import type { PreviewCommand } from '../../ipc-contract'
import { run } from '../store'
import { LinkHoverCard, useLinkCard } from './LinkHoverCard'
import { useMenu } from './menu'
import { siteMark } from './sites'

export function WebLink({ href, children }: { readonly href: string; readonly children: ReactNode }) {
  const { open, setOpen, holder, toggle, onKeyDown } = useMenu<HTMLSpanElement, HTMLAnchorElement>()
  const card = useLinkCard(href, toggle)
  const Mark = siteMark(href)
  // The open menu sits where the card would, and its 2 px gap is a pointer leave, so no card while it is open.
  const shown = open ? null : card.drawn
  const act = (command: PreviewCommand) => {
    setOpen(false)
    void run(command)
  }
  return (
    <>
      <span className="web-link" ref={holder} onKeyDown={onKeyDown} onPointerEnter={() => { if (!open) card.send('enter') }} onPointerLeave={() => card.send('leave')}>
        <a
          ref={toggle} className={Mark === null ? undefined : 'site-link'} href={href} target="_blank" rel="noreferrer" aria-expanded={open} aria-describedby={shown === null ? undefined : card.id}
          // A press focuses the link too, and only keyboard focus asks for the card.
          onFocus={event => { if (!open && event.currentTarget.matches(':focus-visible')) card.send('focus') }}
          onBlur={() => card.send('blur')}
          onClick={event => {
            event.preventDefault()
            card.send('dismiss')
            setOpen(shown => !shown)
          }}
        >
          {Mark !== null && <Mark />}
          {children}
        </a>
        {open && (
          <span className="link-menu">
            <button type="button" onClick={() => act({ do: 'preview', url: href })}>Preview</button>
            <button type="button" onClick={() => act({ do: 'browse', url: href })}>Open in browser</button>
          </span>
        )}
      </span>
      {/* Beside the link's holder, not in it, so moving between the link and the card is a leave and an enter for each. */}
      {shown !== null && <LinkHoverCard id={card.id} href={href} drawn={shown} anchor={toggle} send={card.send} />}
    </>
  )
}
