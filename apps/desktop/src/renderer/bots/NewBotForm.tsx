import type { BotCreated, BotDraft, BotId, CommandOutcome, ModelMenu, PetDrawn } from '@highwing/hermes/domain'
import { useState } from 'react'
import { BotForm } from './BotForm'
import { EMPTY_DRAFT, type Submitted } from './bot-form'
import { DEFAULT_LOOK, pictureOf, type Look } from './look'
import { LookPicker, type LookCalls } from './LookPicker'
import { useDrawPetQuietly } from './pictures'

export interface NewBotFormProps {
  readonly problemOf: (name: string) => string | null
  readonly models: ModelMenu | 'loading'
  readonly looks: LookCalls
  readonly onCreate: (draft: BotDraft, picture: string) => Promise<CommandOutcome<BotCreated>>
  readonly onDrawPicture: (bot: BotId, epoch: number) => Promise<CommandOutcome<PetDrawn>>
  readonly onClose: () => void
}

const UNDRAWN: Submitted = { ok: false, refusal: { kind: 'rejected', message: "Highwing couldn't draw that picture. Pick another one." } }

export function NewBotForm({ problemOf, models, looks, onCreate, onDrawPicture, onClose }: NewBotFormProps) {
  const drawPet = useDrawPetQuietly(onDrawPicture)
  const [look, setLook] = useState<Look>(DEFAULT_LOOK)
  const [waiting, setWaiting] = useState<string | null>(null)
  const create = async (draft: BotDraft): Promise<Submitted> => {
    const picture = await pictureOf(look, draft.name).catch(() => null)
    if (picture === null) return UNDRAWN
    const made = await onCreate(draft, picture)
    if (made.ok && look === DEFAULT_LOOK) drawPet(made.value.bot)
    return made
  }
  return (
    <BotForm
      title="New bot" submitLabel="Create" initial={EMPTY_DRAFT} problemOf={problemOf} models={models} onSubmit={create} onClose={onClose} focusName
      waitingFor={waiting}
    >
      {draft => <LookPicker look={look} name={draft.name} calls={looks} onLook={setLook} onWaiting={setWaiting} />}
    </BotForm>
  )
}
