import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type Ref, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { placeMenu } from '../chrome/popup-menu'
import { run } from '../store'
import { askPreview, AT_REST, cardStep, drawnOf, linkInView, waitOf, type CardEvent, type Drawn } from './link-card'

export interface LinkCardHandle {
  readonly drawn: Drawn | null
  readonly id: string
  send(event: CardEvent): void
}

export function useLinkCard(href: string, anchor: RefObject<HTMLElement | null>): LinkCardHandle {
  const [intent, send] = useReducer(cardStep, AT_REST)
  const id = useId()
  const cardFor = useRef(href)
  useLayoutEffect(() => {
    if (cardFor.current === href) return
    cardFor.current = href
    send({ retarget: { over: anchor.current?.matches(':hover') ?? false } })
  }, [href, anchor])
  useEffect(() => {
    const ms = waitOf(intent.phase)
    if (ms === null) return
    const timer = setTimeout(() => send('elapsed'), ms)
    return () => clearTimeout(timer)
  }, [intent.phase])
  useEffect(() => {
    if (intent.phase !== 'asking') return
    let live = true
    void askPreview(href, url => run({ do: 'linkPreview', url })).then(answer => {
      if (live) send({ answer })
    })
    return () => {
      live = false
    }
  }, [intent.phase, href])
  return { drawn: drawnOf(intent), id, send }
}

interface ViewProps {
  readonly id: string
  readonly href: string
  readonly drawn: Drawn
  readonly iconUrl: string | null
  readonly ref?: Ref<HTMLSpanElement>
  readonly onPointerEnter?: () => void
  readonly onPointerLeave?: () => void
}

export function LinkCardView({ id, href, drawn, iconUrl, ...rest }: ViewProps) {
  const [broken, setBroken] = useState(false)
  return (
    <span className="link-card" role="tooltip" id={id} {...rest}>
      {drawn.s === 'page' && drawn.title !== null
        ? <span className="link-card-title">{drawn.title}</span>
        : <span className="link-card-url">{href}</span>}
      {drawn.s === 'page' && (
        <span className="link-card-site">
          {iconUrl !== null && !broken && <img alt="" src={iconUrl} onError={() => setBroken(true)} />}
          <span>{drawn.site ?? drawn.host}</span>
          {drawn.site !== null && <span className="link-card-host">{drawn.host}</span>}
        </span>
      )}
    </span>
  )
}

const viewport = () => ({ width: window.innerWidth, height: window.innerHeight })

/** It portals to the body because `.turn > .thread` has `content-visibility: auto`, which clips a positioned child. */
export function LinkHoverCard({ id, href, drawn, anchor, send }: { readonly id: string; readonly href: string; readonly drawn: Drawn; readonly anchor: RefObject<HTMLElement | null>; readonly send: (event: CardEvent) => void }) {
  const card = useRef<HTMLSpanElement>(null)
  const [icon, setIcon] = useState<string | null>(null)

  useLayoutEffect(() => {
    const held = drawn.s === 'page' ? drawn.icon : null
    if (held === null) return
    const url = URL.createObjectURL(new Blob([held.bytes as Uint8Array<ArrayBuffer>], { type: held.type }))
    setIcon(url)
    return () => {
      URL.revokeObjectURL(url)
      setIcon(null)
    }
  }, [drawn])

  useLayoutEffect(() => {
    const drawnCard = card.current
    if (drawnCard === null) return
    const place = () => {
      const link = anchor.current?.getBoundingClientRect()
      if (link === undefined) return
      drawnCard.style.visibility = linkInView(link, viewport()) ? '' : 'hidden'
      const { left, top } = placeMenu({ at: 'line', left: link.left, top: link.top, bottom: link.bottom }, drawnCard.getBoundingClientRect(), viewport())
      drawnCard.style.left = `${left}px`
      drawnCard.style.top = `${top}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(drawnCard)
    // A layout change can carry the link across the window's edge with no scroll.
    const crossing = new IntersectionObserver(place)
    if (anchor.current !== null) crossing.observe(anchor.current)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      crossing.disconnect()
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [anchor])

  useEffect(() => {
    const claimEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || card.current?.style.visibility === 'hidden') return
      event.stopPropagation()
      send('dismiss')
    }
    window.addEventListener('keydown', claimEscape, true)
    return () => window.removeEventListener('keydown', claimEscape, true)
  }, [send])

  return createPortal(
    <LinkCardView id={id} href={href} drawn={drawn} iconUrl={icon} ref={card} onPointerEnter={() => send('enter')} onPointerLeave={() => send('leave')} />,
    document.body
  )
}
