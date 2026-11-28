import { PETS_PER_DRAW, type CommandOutcome, type PetIdea, type PetPick, type PetSketch, type PetSketchId } from '@highwing/hermes/domain'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { PetGallery, type Gallery } from './PetGallery'
import { useBlobUrl } from './pictures'

const DESCRIBE_MAX = 300

interface PetWindowProps {
  readonly title: string
  /** While a pick is being saved, Cancel waits: it could not take the save back. */
  readonly saving: boolean
  readonly onClose: () => void
  readonly children: ReactNode
}

function PetWindow({ title, saving, onClose, children }: PetWindowProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useLayoutEffect(() => {
    const shown = dialog.current
    if (shown?.open === false) shown.showModal()
    return () => shown?.close()
  }, [])
  return (
    <dialog
      ref={dialog} className="confirm-dialog pet-window" aria-labelledby={heading}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!saving) onClose() }}
    >
      <h2 id={heading}>{title}</h2>
      {children}
      <div className="actions">
        <button type="button" disabled={saving} onClick={onClose}>Cancel</button>
      </div>
    </dialog>
  )
}

type Saving = { readonly at: 'idle'; readonly words: string | null } | { readonly at: 'saving'; readonly what: string }

/** Saves `pet` and closes on success, or keeps the window open with Hermes's words. */
function useSave(onUse: (pet: PetPick) => Promise<CommandOutcome>, onClose: () => void) {
  const [saving, setSaving] = useState<Saving>({ at: 'idle', words: null })
  const save = async (what: string, pet: PetPick) => {
    setSaving({ at: 'saving', what })
    const used = await onUse(pet)
    if (used.ok) onClose()
    else setSaving({ at: 'idle', words: used.refusal.message })
  }
  return { saving, save }
}

function SaveWords({ saving }: { readonly saving: Saving }) {
  if (saving.at === 'saving') return <p className="look-hint" role="status">Saving…</p>
  return saving.words === null ? null : <p className="form-refused" role="alert">{saving.words}</p>
}

interface ChoosePetProps {
  readonly name: string
  readonly gallery: Gallery
  readonly onUse: (pet: PetPick) => Promise<CommandOutcome>
  readonly onClose: () => void
}

export function ChoosePet({ name, gallery, onUse, onClose }: ChoosePetProps) {
  const { saving, save } = useSave(onUse, onClose)
  return (
    <PetWindow title="Choose a pet" saving={saving.at === 'saving'} onClose={onClose}>
      <p className="look-hint">Click a pet to make it {name}'s picture.</p>
      <PetGallery
        gallery={gallery} chosen={saving.at === 'saving' ? saving.what : null} disabled={saving.at === 'saving'}
        onPick={pet => void save(pet.slug, { from: 'gallery', slug: pet.slug, url: pet.url })}
      />
      <SaveWords saving={saving} />
    </PetWindow>
  )
}

/** What Draw asks for: Auto, or the typed words. null while Describe has nothing typed, so there is nothing to draw. */
export function ideaOf(from: PetIdea['from'], typed: string): PetIdea | null {
  if (from === 'bot') return { from: 'bot' }
  return typed.trim() === '' ? null : { from: 'words', words: typed.trim() }
}

type Drawing = { readonly at: 'idle'; readonly came: number | null; readonly words: string | null } | { readonly at: 'drawing' }

function SketchTile({ sketch, at, pressed, disabled, onPick }: { readonly sketch: PetSketch; readonly at: number; readonly pressed: boolean; readonly disabled: boolean; readonly onPick: () => void }) {
  const url = useBlobUrl(sketch.picture)
  return (
    <button type="button" className="pet-draft" aria-label={`Pet ${at}`} aria-pressed={pressed} disabled={disabled} onClick={onPick}>
      {url !== null && <img src={url} alt="" width={64} height={64} />}
    </button>
  )
}

interface DrawPetProps {
  readonly name: string
  readonly onDraw: (idea: PetIdea) => Promise<CommandOutcome<readonly PetSketch[]>>
  readonly onUse: (pet: PetPick) => Promise<CommandOutcome>
  readonly onClose: () => void
}

export function DrawPet({ name, onDraw, onUse, onClose }: DrawPetProps) {
  const [from, setFrom] = useState<PetIdea['from']>('bot')
  const [typed, setTyped] = useState('')
  const [sketches, setSketches] = useState<readonly PetSketch[]>([])
  const [drawing, setDrawing] = useState<Drawing>({ at: 'idle', came: null, words: null })
  const { saving, save } = useSave(onUse, onClose)
  const ids = useId()
  const idea = ideaOf(from, typed)
  const busy = drawing.at === 'drawing' || saving.at === 'saving'

  const draw = async (asked: PetIdea) => {
    setDrawing({ at: 'drawing' })
    const drawn = await onDraw(asked)
    if (drawn.ok) setSketches(held => [...held, ...drawn.value])
    setDrawing({ at: 'idle', came: drawn.ok ? drawn.value.length : null, words: drawn.ok ? null : drawn.refusal.message })
  }
  const keep = (sketch: PetSketchId) => void save(sketch, { from: 'drawn', sketch })

  return (
    <PetWindow title="Draw a pet" saving={saving.at === 'saving'} onClose={onClose}>
      <fieldset className="pet-idea" disabled={busy}>
        <legend>Draw from</legend>
        <label>
          <input type="radio" name={`${ids}-from`} checked={from === 'bot'} onChange={() => setFrom('bot')} />
          Auto: from {name}'s name and description
        </label>
        <label>
          <input type="radio" name={`${ids}-from`} checked={from === 'words'} onChange={() => setFrom('words')} />
          Describe:
        </label>
        <textarea
          aria-label="Describe the pet" rows={2} maxLength={DESCRIBE_MAX} value={typed} placeholder="Like “a small blue fox with goggles”"
          onFocus={() => setFrom('words')} onChange={event => setTyped(event.target.value)}
        />
      </fieldset>
      <div className="pet-draw">
        <p className="look-hint">Each draw asks Hermes for {PETS_PER_DRAW} pets. Nothing is saved until you click one.</p>
        <button type="button" className="primary" disabled={idea === null || busy} aria-busy={drawing.at === 'drawing' || undefined} onClick={() => { if (idea !== null) void draw(idea) }}>
          {drawing.at === 'drawing' ? 'Drawing…' : sketches.length === 0 ? 'Draw' : 'Draw more'}
        </button>
      </div>
      {(sketches.length > 0 || drawing.at === 'drawing') && (
        <div className="pet-drafts" role="group" aria-label="Pets Hermes drew">
          {sketches.map((sketch, at) => (
            <SketchTile key={sketch.id} sketch={sketch} at={at + 1} pressed={saving.at === 'saving' && saving.what === sketch.id} disabled={busy} onPick={() => keep(sketch.id)} />
          ))}
          {drawing.at === 'drawing' && Array.from({ length: PETS_PER_DRAW }, (_, at) => <span key={`drawing-${at}`} className="pet-draft drawing" aria-hidden="true" />)}
        </div>
      )}
      {drawing.at === 'drawing' && <p className="look-hint" role="status">Hermes is drawing {PETS_PER_DRAW} pets. This can take a minute.</p>}
      {drawing.at === 'idle' && drawing.came !== null && saving.at === 'idle' && (
        <p className="look-hint" role="status">Hermes drew {drawing.came === PETS_PER_DRAW ? `${PETS_PER_DRAW} pets` : `${drawing.came} of ${PETS_PER_DRAW} pets`}. Click one to use it.</p>
      )}
      {drawing.at === 'idle' && drawing.words !== null && <p className="form-refused" role="alert">{drawing.words}</p>}
      <SaveWords saving={saving} />
    </PetWindow>
  )
}
