import { FRESH_START, type Bot, type BotCreated, type BotDraft, type BotId, type BotStart, type CommandOutcome, type ModelMenu, type PetDrawn } from '@highwing/hermes/domain'
import { useId, useState } from 'react'
import { Switch } from '../chrome/Switch'
import { BotForm } from './BotForm'
import { EMPTY_DRAFT, type Submitted } from './bot-form'
import { DEFAULT_LOOK, pictureOf, type Look } from './look'
import { LookPicker, type LookCalls } from './LookPicker'
import { useDrawPetQuietly } from './pictures'

export interface NewBotFormProps {
  readonly problemOf: (name: string) => string | null
  readonly sources: readonly Bot[]
  readonly models: ModelMenu | 'loading'
  readonly looks: LookCalls
  readonly onCreate: (draft: BotDraft, picture: string, start: BotStart) => Promise<CommandOutcome<BotCreated>>
  readonly onDrawPicture: (bot: BotId, epoch: number) => Promise<CommandOutcome<PetDrawn>>
  readonly onClose: () => void
}

const UNDRAWN: Submitted = { ok: false, refusal: { kind: 'rejected', message: "Highwing couldn't draw that picture. Pick another one." } }
const FRESH = ''
const SHARE_OFF = "Off: Hermes copies none of its main keys, logins or model into the new bot, which can still read the main sign-ins. A bot started from another keeps that bot's keys."

export function NewBotForm({ problemOf, sources, models, looks, onCreate, onDrawPicture, onClose }: NewBotFormProps) {
  const drawPet = useDrawPetQuietly(onDrawPicture)
  const ids = useId()
  const [look, setLook] = useState<Look>(DEFAULT_LOOK)
  const [waiting, setWaiting] = useState<string | null>(null)
  const [start, setStart] = useState<BotStart>(FRESH_START)
  const source = start.from === 'bot' ? sources.find(bot => bot.id === start.bot) ?? null : null
  const create = async (draft: BotDraft): Promise<Submitted> => {
    const picture = await pictureOf(look, draft.name).catch(() => null)
    if (picture === null) return UNDRAWN
    const made = await onCreate(draft, picture, start)
    if (made.ok && look === DEFAULT_LOOK) drawPet(made.value.bot)
    return made
  }
  const startFrom = (id: string) =>
    setStart(id === FRESH ? { from: 'fresh', skills: true, shareKeys: start.shareKeys } : { from: 'bot', bot: id as BotId, shareKeys: start.shareKeys })
  const below = (
    <>
      <div className="field">
        <label htmlFor={`${ids}-start`}>Start from</label>
        <select id={`${ids}-start`} value={start.from === 'bot' ? start.bot : FRESH} onChange={event => startFrom(event.target.value)}>
          <option value={FRESH}>A fresh bot</option>
          {sources.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          {start.from === 'bot' && source === null && <option value={start.bot}>{start.bot}, no longer listed</option>}
        </select>
      </div>
      <div className="field">
        <label className="toggle">
          <Switch checked={start.shareKeys} aria-describedby={`${ids}-share`} onChange={event => setStart({ ...start, shareKeys: event.target.checked })} />
          Share keys and accounts
        </label>
        <p className="field-hint" id={`${ids}-share`}>{SHARE_OFF}</p>
      </div>
      {start.from === 'fresh' && (
        <div className="field">
          <label className="toggle">
            <Switch checked={!start.skills} onChange={event => setStart({ ...start, skills: !event.target.checked })} />
            Skip bundled skills
          </label>
        </div>
      )}
    </>
  )
  return (
    <BotForm
      title="New bot" submitLabel="Create" initial={EMPTY_DRAFT} problemOf={problemOf} models={models} onSubmit={create} onClose={onClose} focusName
      waitingFor={waiting} afterPersona={below} sourceName={source?.name ?? (start.from === 'bot' ? start.bot : null)}
    >
      {draft => <LookPicker look={look} name={draft.name} calls={looks} onLook={setLook} onWaiting={setWaiting} />}
    </BotForm>
  )
}
