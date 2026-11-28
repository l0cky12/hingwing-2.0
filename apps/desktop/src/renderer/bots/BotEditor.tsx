import type { Bot, BotDetails, BotDraft, BotId, CommandOutcome, PetDrawn } from '@highwing/hermes/domain'
import { useContext, useState, type ReactNode } from 'react'
import type { PictureChoice } from '../../ipc-contract'
import { Epoch } from '../store'
import { Avatar } from './Avatar'
import { BotForm } from './BotForm'
import { draftOf, saveEdit, type EditCalls, type Submitted } from './bot-form'
import { useForgetPicture } from './pictures'

export interface BotEditorProps extends EditCalls {
  readonly bot: Bot
  readonly details: BotDetails
  readonly onPickPicture: (bot: BotId) => Promise<CommandOutcome<PictureChoice>>
  readonly onRemovePicture: (bot: BotId) => Promise<CommandOutcome>
  /** `epoch`: the connection the editor was opened on, so main refuses a draw once another Hermes is live. */
  readonly onDrawPicture: (bot: BotId, epoch: number) => Promise<CommandOutcome<PetDrawn>>
  readonly onClose: () => void
  readonly className?: string
  readonly tabs?: (sending: boolean) => ReactNode
}

type Picturing = { readonly doing: 'file' | 'pet' | null; readonly words: string | null; readonly dropped: boolean }

export function BotEditor({ bot, details: loaded, onDescribe, onEdit, onPickPicture, onRemovePicture, onDrawPicture, onClose, className, tabs }: BotEditorProps) {
  const [details, setDetails] = useState(loaded)
  const [picturing, setPicturing] = useState<Picturing>({ doing: null, words: null, dropped: false })
  const forget = useForgetPicture()
  const epoch = useContext(Epoch)

  const save = async (draft: BotDraft): Promise<Submitted> => {
    const saved = await saveEdit(details, draft, { onDescribe, onEdit })
    setDetails(saved.details)
    return saved.submitted
  }
  const picture = async (doing: 'file' | 'pet', change: () => Promise<CommandOutcome<PictureChoice | PetDrawn | void>>) => {
    setPicturing({ doing, words: null, dropped: false })
    const outcome = await change()
    if (outcome.ok && outcome.value !== 'cancelled' && outcome.value !== 'dropped') forget(bot.id)
    setPicturing({ doing: null, words: outcome.ok ? null : outcome.refusal.message, dropped: outcome.ok && outcome.value === 'dropped' })
  }

  return (
    <BotForm title={details.name} submitLabel="Save" initial={draftOf(loaded)} problemOf={() => null} models="none" onSubmit={save} onClose={onClose} className={className}>
      {(_, sending) => (
        <>
          {tabs?.(sending)}
          <div className="bot-picture">
            <Avatar bot={bot} size={56} />
            <button type="button" disabled={picturing.doing !== null} onClick={() => void picture('file', () => onPickPicture(bot.id))}>Upload picture</button>
            <button type="button" disabled={picturing.doing !== null} onClick={() => void picture('pet', () => onDrawPicture(bot.id, epoch))}>{picturing.doing === 'pet' ? 'Drawing…' : 'Generate pet picture'}</button>
            {bot.picture && <button type="button" disabled={picturing.doing !== null} onClick={() => void picture('file', () => onRemovePicture(bot.id))}>Remove picture</button>}
            {picturing.dropped && <p className="look-hint" role="status">The picture changed while Hermes drew, so the pet wasn't kept.</p>}
            {picturing.words !== null && <p className="form-refused" role="alert">{picturing.words}</p>}
          </div>
        </>
      )}
    </BotForm>
  )
}
