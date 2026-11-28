import { BOT_TEMPLATES, type TemplateAnswers } from '@highwing/hermes/domain'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindowCommand } from '../src/ipc-contract'

const seen = vi.hoisted(() => ({ slots: [] as unknown[], at: 0, commands: [] as WindowCommand[], made: null as unknown, epochs: [] as number[] }))

vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useState: (start: unknown) => {
    const at = seen.at++
    if (at >= seen.slots.length) seen.slots.push(start)
    return [seen.slots[at], (next: unknown) => { seen.slots[at] = next }]
  },
  useRef: (start: unknown) => ({ current: start }),
  useContext: () => 7
}))
vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async (command: WindowCommand) => {
    seen.commands.push(command)
    return command.do === 'createFromTemplate' ? seen.made : { ok: true, value: 'kept' }
  },
  runAt: async (at: number, command: WindowCommand) => {
    seen.epochs.push(at)
    seen.commands.push(command)
    return { ok: true, value: 'kept' }
  },
  useTopic: () => undefined
}))
vi.mock('../src/renderer/bots/look', async original => ({
  ...(await original<typeof import('../src/renderer/bots/look')>()),
  pictureOf: async () => 'data:image/png;base64,iVBORw0KGgo='
}))

const { TemplatesPanel } = await import('../src/renderer/apps/Connectors')

interface Props { readonly [key: string]: unknown; readonly children?: ReactNode }
const elements = (node: ReactNode): ReactElement<Props>[] => {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Props>(node)) return []
  return [node, ...Object.values(node.props).flatMap(value => (isValidElement(value) || Array.isArray(value) ? elements(value as ReactNode) : []))]
}
const panel = () => {
  seen.at = 0
  return elements(TemplatesPanel())
}

const TEMPLATE = BOT_TEMPLATES[0]!
const ANSWERS: TemplateAnswers = { name: 'builder', folder: '', time: '02:00' }

async function create() {
  const use = panel().find(({ props }) => props['aria-label'] === `Use template ${TEMPLATE.name}`)!
  ;(use.props['onClick'] as (event: { currentTarget: null }) => void)({ currentTarget: null })
  const dialog = panel().find(({ props }) => typeof props['onCreate'] === 'function')!
  await (dialog.props['onCreate'] as (answers: TemplateAnswers) => Promise<unknown>)(ANSWERS)
}

beforeEach(() => {
  seen.slots = []
  seen.commands = []
  seen.epochs = []
})

describe('a bot made from a template', () => {
  it.each([
    ['with no warning', []],
    ['with a warning', ["Hermes didn't schedule the nightly job."]]
  ])('asks Hermes to draw it a pet once it is made %s', async (_, warnings) => {
    seen.made = { ok: true, value: { bot: 'builder', warnings } }
    await create()
    expect(seen.commands.map(command => command.do)).toEqual(['createFromTemplate', 'drawBotPicture'])
    expect(seen.commands.at(-1)).toEqual({ do: 'drawBotPicture', bot: 'builder' })
    expect(seen.epochs, 'sent on the connection the panel was opened on').toEqual([7])
  })

  it('asks for no pet when Hermes did not make the bot', async () => {
    seen.made = { ok: false, refusal: { kind: 'rejected', message: 'A bot with that name already exists.' } }
    await create()
    expect(seen.commands.map(command => command.do)).toEqual(['createFromTemplate'])
  })
})
