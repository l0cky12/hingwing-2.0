import type { SessionId } from '@highwing/hermes/domain'
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { parseImageRequest, type Bridge, type ImageRequest } from '../../ipc-contract'
import { Gallery, ShelfContext, type Shelf } from './Gallery'
import { nameOf, type PictureId } from './gallery-model'

/** The session whose steps the thread shows, which a tool image or a page drawn in the thread is asked for by. null where no session is watched. */
export const ImageSessionContext = createContext<SessionId | null>(null)

export type ImageState =
  | { readonly s: 'loading' }
  | { readonly s: 'ready'; readonly url: string; readonly blob: Blob }
  | { readonly s: 'failed' }

const LOADING: ImageState = { s: 'loading' }
const FAILED: ImageState = { s: 'failed' }

const keyOf = (request: ImageRequest | null): string => {
  switch (request?.kind) {
    case undefined: return ''
    case 'web': return `web ${request.url}`
    case 'tool':
    case 'media': return `${request.kind} ${request.sessionId} ${request.path}`
    case 'attachment': return `attachment ${request.id}`
  }
}

/** What a request comes to. The blob URL it holds is the caller's to revoke. */
export async function settle(request: ImageRequest | null, bridge: Pick<Bridge, 'image'>): Promise<ImageState> {
  // The renderer's own check, so a link main would refuse never makes the trip.
  if (request === null || parseImageRequest(request) === null) return FAILED
  try {
    const outcome = await bridge.image(request)
    if (!outcome.ok) return FAILED
    const blob = new Blob([outcome.bytes as Uint8Array<ArrayBuffer>], { type: outcome.type })
    return { s: 'ready', url: URL.createObjectURL(blob), blob }
  } catch {
    return FAILED
  }
}

export function useImage(request: ImageRequest | null): ImageState {
  const key = keyOf(request)
  const [held, setHeld] = useState<{ readonly key: string; readonly state: ImageState } | null>(null)
  useEffect(() => {
    let live = true
    let url: string | null = null
    void settle(request, window.highwing).then(state => {
      if (state.s === 'ready') url = state.url
      if (live) setHeld({ key, state })
      else if (url !== null) URL.revokeObjectURL(url)
    })
    return () => {
      live = false
      if (url !== null) URL.revokeObjectURL(url)
    }
    // `request` is rebuilt every render, and `key` says when it means something else.
  }, [key])
  return request === null || parseImageRequest(request) === null ? FAILED : held?.key === key ? held.state : LOADING
}

const MISSED = "Couldn't load this image."

export function ImageView(props: { readonly state: ImageState; readonly alt: string; readonly name: string }) {
  const shelf = useContext(ShelfContext)
  return shelf === null ? <Gallery><ImageView {...props} /></Gallery> : <Drawn {...props} shelf={shelf} />
}

function Drawn({ state, alt, name, shelf }: { readonly state: ImageState; readonly alt: string; readonly name: string; readonly shelf: Shelf }) {
  const id = useId() as PictureId
  const [broken, setBroken] = useState<string | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  // Bytes that pass the sniff can still fail to decode, as a truncated PNG does.
  const drawn = state.s === 'ready' && broken !== state.url ? state : null
  const url = drawn?.url
  const blob = drawn?.blob
  useLayoutEffect(() => {
    if (url === undefined || blob === undefined || opener.current === null) return
    return shelf.show({ id, url, blob, alt, name }, opener.current)
  }, [shelf, id, url, blob, alt, name])
  if (state.s === 'loading') return <span className="pic-slot" aria-busy="true" />
  if (drawn === null) {
    return (
      <span className="pic-failed" data-no-find="">
        {alt !== '' && <span className="pic-alt">{alt}</span>}
        {MISSED}
      </span>
    )
  }
  return (
    <button
      type="button"
      className="pic"
      aria-haspopup="dialog"
      ref={opener}
      onClick={event => {
        // An image inside a link would otherwise also send the link to the browser.
        event.preventDefault()
        shelf.open(id)
      }}
    >
      <img alt={alt} src={drawn.url} onError={() => setBroken(drawn.url)} />
    </button>
  )
}

export function ThreadImage({ request, alt }: { readonly request: ImageRequest | null; readonly alt: string }) {
  return <ImageView state={useImage(request)} alt={alt} name={nameOf(request, alt)} />
}
