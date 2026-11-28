import type { CommandOutcome, PetChoice } from '@highwing/hermes/domain'
import { useEffect, useRef, useState } from 'react'
import { useBlobUrl } from './pictures'

export interface PetCalls {
  readonly pets: () => Promise<CommandOutcome<readonly PetChoice[]>>
  readonly petPicture: (pet: PetChoice) => Promise<CommandOutcome<string | null>>
}

type PetList = { readonly at: 'unread' | 'reading' } | { readonly at: 'read'; readonly pets: readonly PetChoice[] } | { readonly at: 'refused'; readonly words: string }
type Thumb = { readonly at: 'loading' | 'missing' } | { readonly at: 'read'; readonly picture: string }

/**
 * Hermes answers `pet.thumb` with no picture alike for a pet with none and for a fetch or read that failed, and keeps nothing on
 * a failure (agent/pet/store.py:233-246). So no picture is never taken as final.
 */
export const thumbOf = (outcome: CommandOutcome<string | null>): Thumb =>
  outcome.ok && outcome.value !== null ? { at: 'read', picture: outcome.value } : { at: 'missing' }

const SHOWN_PETS = 24
const SHOWN_SHARE = 0.1

interface PetTileProps {
  readonly pet: PetChoice
  readonly thumb: Thumb | undefined
  readonly pressed: boolean
  readonly disabled?: boolean
  readonly onShown: () => void
  readonly onPick: (picture: string) => void
}

const titleOfTile = (pet: PetChoice, thumb: Thumb | undefined) => (thumb?.at === 'missing' ? `No picture of ${pet.name} yet` : pet.name)

export function PetTile({ pet, thumb, pressed, disabled = false, onShown, onPick }: PetTileProps) {
  const picture = thumb?.at === 'read' ? thumb.picture : null
  const url = useBlobUrl(picture)
  const tile = useRef<HTMLButtonElement>(null)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    // A tile whose edge only touches the grid's counts as intersecting, so a share of it in view is what counts as shown.
    const watch = new IntersectionObserver(entries => setShown((entries.at(-1)?.intersectionRatio ?? 0) >= SHOWN_SHARE), { threshold: SHOWN_SHARE })
    if (tile.current !== null) watch.observe(tile.current)
    return () => watch.disconnect()
  }, [])
  useEffect(() => {
    if (shown) onShown()
  }, [shown])
  return (
    <button
      ref={tile} type="button" className="look-pet" aria-pressed={pressed} aria-busy={thumb === undefined || thumb.at === 'loading' || undefined}
      disabled={picture === null || disabled} title={titleOfTile(pet, thumb)} onClick={() => { if (picture !== null) onPick(picture) }}
    >
      <span className="look-pet-art">{url !== null && <img src={url} alt="" width={40} height={40} />}</span>
      <span className="look-pet-name">{pet.name}</span>
    </button>
  )
}

const matchesOf = (pets: readonly PetChoice[], query: string) => {
  const words = query.trim().toLowerCase()
  return pets.filter(pet => words === '' || pet.name.toLowerCase().includes(words) || pet.slug.toLowerCase().includes(words)).slice(0, SHOWN_PETS)
}

/** The gallery's list, search and thumbs, held by whoever shows it so they outlast the gallery being shut and shown again. */
export function usePetGallery(calls: PetCalls) {
  const [list, setList] = useState<PetList>({ at: 'unread' })
  const [query, setQuery] = useState('')
  const [thumbs, setThumbs] = useState<ReadonlyMap<string, Thumb>>(new Map())
  return {
    list, query, setQuery, thumbs,
    /** Reads the list unless it is read or being read. Call it as the gallery is shown. */
    read: () => {
      if (list.at !== 'unread' && list.at !== 'refused') return
      setList({ at: 'reading' })
      void calls.pets().then(outcome => setList(outcome.ok ? { at: 'read', pets: outcome.value } : { at: 'refused', words: outcome.refusal.message }))
    },
    // Hermes reads thumbs on a small pool shared with every slow call, so only a tile the user can see asks for its own.
    readThumb: (pet: PetChoice) => {
      const held = thumbs.get(pet.slug)
      if (held !== undefined && held.at !== 'missing') return
      setThumbs(now => new Map(now).set(pet.slug, { at: 'loading' }))
      void calls.petPicture(pet).then(outcome => setThumbs(now => new Map(now).set(pet.slug, thumbOf(outcome))))
    }
  }
}

export type Gallery = ReturnType<typeof usePetGallery>

interface PetGalleryProps {
  readonly gallery: Gallery
  /** The slug of the pet shown as picked. */
  readonly chosen: string | null
  readonly disabled?: boolean
  readonly onPick: (pet: PetChoice, picture: string) => void
}

export function PetGallery({ gallery: { list, query, setQuery, thumbs, readThumb }, chosen, disabled = false, onPick }: PetGalleryProps) {
  const matches = list.at === 'read' ? matchesOf(list.pets, query) : []
  return (
    <>
      {/* Enter in the search box would otherwise submit the form around it. */}
      <input
        aria-label="Search pets" placeholder="Search pets" value={query} autoComplete="off" spellCheck={false}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}
      />
      {list.at === 'reading' && <p className="look-hint" role="status">Loading pets…</p>}
      {list.at === 'refused' && <p className="form-refused" role="alert">{list.words}</p>}
      {list.at === 'read' && list.pets.length === 0 && <p className="look-note">This Hermes lists no pets.</p>}
      {list.at === 'read' && list.pets.length > 0 && matches.length === 0 && <p className="look-note">No pets match “{query.trim()}”.</p>}
      {matches.length > 0 && (
        <div className="look-pets" role="group" aria-label="Pets">
          {matches.map(pet => (
            <PetTile
              key={pet.slug} pet={pet} thumb={thumbs.get(pet.slug)} pressed={chosen === pet.slug} disabled={disabled}
              onShown={() => readThumb(pet)} onPick={picture => onPick(pet, picture)}
            />
          ))}
        </div>
      )}
    </>
  )
}
