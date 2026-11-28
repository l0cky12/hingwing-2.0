import type { Bot, BotDetails, BotDraft, BotId, CommandOutcome, PetIdea, PetPick, PetSketch } from '@highwing/hermes/domain'
import { useContext, useRef, useState, type ReactNode } from 'react'
import type { PictureChoice } from '../../ipc-contract'
import { Epoch } from '../store'
import { Avatar } from './Avatar'
import { BotForm } from './BotForm'
import { draftOf, saveEdit, type EditCalls, type Submitted } from './bot-form'
import { usePetGallery, type PetCalls } from './PetGallery'
import { ChoosePet, DrawPet } from './PetWindows'
import { useForgetPicture } from './pictures'

export interface BotEditorProps extends EditCalls {
  readonly bot: Bot
  readonly details: BotDetails
  readonly onPickPicture: (bot: BotId) => Promise<CommandOutcome<PictureChoice>>
  readonly onRemovePicture: (bot: BotId) => Promise<CommandOutcome>
  /** `epoch`: the connection the editor was opened on, so main refuses a draw or a pick once another Hermes is live. */
  readonly onSketchPets: (bot: BotId, idea: PetIdea, epoch: number) => Promise<CommandOutcome<readonly PetSketch[]>>
  readonly onUsePet: (bot: BotId, pet: PetPick, epoch: number) => Promise<CommandOutcome>
  readonly pets: PetCalls
  readonly onClose: () => void
  readonly className?: string
  readonly tabs?: (sending: boolean) => ReactNode
}

type Picturing = { readonly busy: boolean; readonly words: string | null }
type PetWindow = 'choose' | 'draw' | null

export function BotEditor({ bot, details: loaded, onDescribe, onEdit, onPickPicture, onRemovePicture, onSketchPets, onUsePet, pets, onClose, className, tabs }: BotEditorProps) {
  const [details, setDetails] = useState(loaded)
  const [picturing, setPicturing] = useState<Picturing>({ busy: false, words: null })
  const [shown, setShown] = useState<PetWindow>(null)
  const gallery = usePetGallery(pets)
  const openers = { choose: useRef<HTMLButtonElement>(null), draw: useRef<HTMLButtonElement>(null) }
  const forget = useForgetPicture()
  const epoch = useContext(Epoch)

  const save = async (draft: BotDraft): Promise<Submitted> => {
    const saved = await saveEdit(details, draft, { onDescribe, onEdit })
    setDetails(saved.details)
    return saved.submitted
  }
  const picture = async (change: () => Promise<CommandOutcome<PictureChoice | void>>) => {
    setPicturing({ busy: true, words: null })
    const outcome = await change()
    if (outcome.ok && outcome.value !== 'cancelled') forget(bot.id)
    setPicturing({ busy: false, words: outcome.ok ? null : outcome.refusal.message })
  }
  const open = (next: Exclude<PetWindow, null>) => {
    if (next === 'choose') gallery.read()
    setPicturing({ busy: false, words: null })
    setShown(next)
  }
  const shut = () => {
    if (shown !== null) openers[shown].current?.focus()
    setShown(null)
  }
  const usePet = async (pet: PetPick) => {
    const used = await onUsePet(bot.id, pet, epoch)
    if (used.ok) forget(bot.id)
    return used
  }

  return (
    <>
      <BotForm title={details.name} submitLabel="Save" initial={draftOf(loaded)} problemOf={() => null} models="none" onSubmit={save} onClose={onClose} className={className}>
        {(_, sending) => (
          <>
            {tabs?.(sending)}
            <div className="bot-picture">
              <Avatar bot={bot} size={56} />
              <div className="bot-picture-actions">
                <button type="button" disabled={picturing.busy} onClick={() => void picture(() => onPickPicture(bot.id))}>Upload picture</button>
                <button ref={openers.choose} type="button" aria-haspopup="dialog" disabled={picturing.busy} onClick={() => open('choose')}>Choose a pet</button>
                <button ref={openers.draw} type="button" aria-haspopup="dialog" disabled={picturing.busy} onClick={() => open('draw')}>Draw a pet</button>
                {bot.picture && <button type="button" disabled={picturing.busy} onClick={() => void picture(() => onRemovePicture(bot.id))}>Remove picture</button>}
              </div>
              {picturing.words !== null && <p className="form-refused" role="alert">{picturing.words}</p>}
            </div>
          </>
        )}
      </BotForm>
      {shown === 'choose' && <ChoosePet name={details.name} gallery={gallery} onUse={usePet} onClose={shut} />}
      {shown === 'draw' && <DrawPet name={details.name} onDraw={idea => onSketchPets(bot.id, idea, epoch)} onUse={usePet} onClose={shut} />}
    </>
  )
}
