import type { BotDraft, BotId, OpenChat } from '@highwing/hermes/domain'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindowCommand } from '../src/ipc-contract'
import { fact, listed } from './support/bots'

/** Each component's hooks keep their values between draws, keyed by the component's place in the tree and the hook's place in it. A component left out of a draw loses them, as an unmounted one does. */
const hooks = vi.hoisted(() => ({ slots: new Map<string, unknown>(), drawn: new Set<string>(), drawing: '', at: 0 }))
const slot = <T,>(start: () => T): [T, (next: T | ((held: T) => T)) => void] => {
  const key = `${hooks.drawing}#${hooks.at++}`
  hooks.drawn.add(key)
  if (!hooks.slots.has(key)) hooks.slots.set(key, start())
  return [hooks.slots.get(key) as T, next => hooks.slots.set(key, typeof next === 'function' ? (next as (held: T) => T)(hooks.slots.get(key) as T) : next)]
}
const seen = vi.hoisted(() => ({ topics: {} as Record<string, unknown>, commands: [] as WindowCommand[], edited: null as Promise<unknown> | null, created: null as unknown, saves: [] as unknown[], drew: null as Promise<unknown> | null, epochs: [] as number[] }))

vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useState: (start: unknown) => slot(() => (typeof start === 'function' ? (start as () => unknown)() : start)),
  useReducer: (reduce: (state: unknown, action: unknown) => unknown, arg: unknown, init?: (arg: unknown) => unknown) => {
    const [state, set] = slot(() => (init === undefined ? arg : init(arg)))
    return [state, (action: unknown) => set((held: unknown) => reduce(held, action))]
  },
  useRef: (start: unknown) => slot(() => ({ current: start }))[0],
  useCallback: (call: unknown) => call,
  useMemo: (make: () => unknown) => make(),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useId: () => 'id',
  useContext: () => 0,
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read()
}))
vi.mock('../src/renderer/store', () => {
  const run = async (command: WindowCommand) => {
    seen.commands.push(command)
    if (command.do === 'describeBot') return { ok: true, value: { bot: command.bot, name: command.bot === 'default' ? 'Emu' : 'Rae', description: '', persona: '', revision: 1 } }
    if (command.do === 'botModels') return { ok: true, value: { options: [{ id: 'careful-large', provider: 'acme', providerName: 'Acme' }], fallback: null } }
    if (command.do === 'editBot' && seen.edited !== null) return seen.edited
    if (command.do === 'createBot' && seen.created !== null) return seen.created
    if (command.do === 'saveLibraryItem') return seen.saves.shift() ?? { ok: true, value: '/home/u/Downloads/notes.md' }
    if (command.do === 'drawBotPicture' && seen.drew !== null) return seen.drew
    return { ok: true, value: undefined }
  }
  return {
    Epoch: {},
    pickBotPicture: async () => ({ ok: true, value: 'cancelled' }),
    run,
    runAt: (at: number, command: WindowCommand) => {
      seen.epochs.push(at)
      return run(command)
    },
    useTopic: (topic: string | null) => (topic === null ? undefined : seen.topics[topic])
  }
})

vi.mock('../src/renderer/bots/look', async original => ({
  ...(await original<typeof import('../src/renderer/bots/look')>()),
  pictureOf: async () => 'data:image/png;base64,iVBORw0KGgo='
}))

const { TopBar } = await import('../src/renderer/chrome/Chrome')

interface Props {
  readonly [key: string]: unknown
  readonly children?: ReactNode
  readonly onClick?: () => void
  readonly onChange?: (event: { readonly target: { readonly value: string } }) => void
  readonly onSubmit?: (event: { readonly preventDefault: () => void }) => void
  readonly onClose?: () => void
  readonly onCreate?: (draft: BotDraft, picture: string) => Promise<unknown>
  readonly onLook?: (look: unknown) => void
}
interface Drawn { readonly type: string; readonly props: Props }

function draw(node: ReactNode, found: Drawn[] = [], path = ''): Drawn[] {
  if (Array.isArray(node)) node.forEach((child, at) => draw(child, found, `${path}.${at}`))
  else if (isValidElement(node)) {
    const { type, props, key } = node as ReactElement<Props>
    if (typeof type === 'function') {
      const here = `${path}/${type.name}${key === null ? '' : `:${key}`}`
      found.push({ type: type.name, props })
      hooks.drawing = here
      hooks.at = 0
      return draw((type as (props: Props) => ReactNode)(props), found, here)
    }
    if (typeof type === 'string') found.push({ type, props })
    draw(props.children, found, typeof type === 'string' ? `${path}/${type}` : path)
  }
  return found
}
const textOf = (node: ReactNode): string =>
  Array.isArray(node) ? node.map(textOf).join('') : typeof node === 'string' ? node : isValidElement(node) ? textOf((node.props as Props).children) : ''
const screen = () => {
  hooks.drawn.clear()
  const drawn = draw(<TopBar target={null} />)
  for (const key of hooks.slots.keys()) if (!hooks.drawn.has(key)) hooks.slots.delete(key)
  return drawn
}
const buttons = (name: string) => screen().filter(({ type, props }) => type === 'button' && (props['aria-label'] === name || textOf(props.children) === name))
const button = (name: string) => buttons(name)[0]
const nameField = () => screen().find(({ type, props }) => type === 'input' && props['id'] === 'id-name')!
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

const RAE = 'rae' as BotId
const OPEN: OpenChat = { shown: { kind: 'bot', bot: RAE, sessionId: 's1' as never }, opening: null, missing: null }

beforeEach(() => {
  hooks.slots.clear()
  seen.commands = []
  seen.edited = null
  seen.created = null
  seen.saves = []
  seen.drew = null
  seen.topics = { open: OPEN, bots: listed(fact('rae', 'Rae')), 'session:s1': { title: 'Bot Chat' } }
  vi.stubGlobal('document', { querySelector: () => null })
})

describe("the open bot's profile panel", () => {
  it('opens the New bot form the plus menu opens, with the models Hermes offers and the same create call', async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    expect(button('Upload picture'), 'the panel is open').toBeDefined()

    const entry = button('New bot…')!
    expect(entry.props['aria-haspopup']).toBe('dialog')
    entry.props.onClick!()
    await settle()

    const drawn = screen()
    const dialog = drawn.filter(({ type }) => type === 'dialog').at(-1)!
    expect(textOf(drawn.filter(({ type }) => type === 'h2').at(-1)!.props.children)).toBe('New bot')
    expect(dialog.props.className).toBe('bot-form')
    expect(button('Create')).toBeDefined()
    expect(drawn.filter(({ type }) => type === 'option').map(({ props }) => textOf(props.children))).toContain('careful-large')
    expect(seen.commands.map(command => command.do)).toEqual(['describeBot', 'botModels'])

    const draft: BotDraft = { name: 'Sam', description: '', model: null, persona: '' }
    await drawn.find(({ type }) => type === 'NewBotForm')!.props.onCreate!(draft, 'data:image/png;base64,')
    expect(seen.commands.at(-1)).toEqual({ do: 'createBot', draft, picture: 'data:image/png;base64,' })
  })

  it('keeps New bot… off while Save is out, since the save landing closes the panel', async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    nameField().props.onChange!({ target: { value: 'Rae Two' } })
    seen.edited = new Promise(() => {})
    expect(button('New bot…')!.props['disabled']).toBe(false)

    screen().find(({ type }) => type === 'form')!.props.onSubmit!({ preventDefault: () => {} })
    expect(seen.commands.at(-1)?.do).toBe('editBot')
    expect(button('New bot…')!.props['disabled']).toBe(true)
  })

  it("shows Hermes's warnings in the panel after a create from it", async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    button('New bot…')!.props.onClick!()
    await settle()
    seen.created = { ok: true, value: { bot: 'sam', warnings: ["Highwing couldn't save the picture."] } }
    const form = screen().find(({ type }) => type === 'NewBotForm')!
    await form.props.onCreate!({ name: 'Sam', description: '', model: null, persona: '' }, 'data:image/png;base64,')
    form.props.onClose!()

    const drawn = screen()
    expect(drawn.some(({ type }) => type === 'NewBotForm'), 'the form closed').toBe(false)
    const warned = drawn.find(({ type, props }) => type === 'p' && props['role'] === 'status' && textOf(props.children).includes('warning'))
    expect(textOf(warned?.props.children)).toBe("Hermes made sam, with a warning: Highwing couldn't save the picture.")
  })

  it('keeps an unsaved edit in the profile through a New bot form that is cancelled', async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    nameField().props.onChange!({ target: { value: 'Rae Two' } })
    button('New bot…')!.props.onClick!()
    await settle()
    expect(screen().some(({ type }) => type === 'NewBotForm')).toBe(true)

    buttons('Cancel').at(-1)!.props.onClick!()
    expect(screen().some(({ type }) => type === 'NewBotForm'), 'the form closed').toBe(false)
    expect(nameField().props['value']).toBe('Rae Two')
  })
})

describe("the open bot's Library tab", () => {
  const ROW = { id: 'hermes:/home/rae/notes.md', type: 'File', name: 'notes.md', when: 'Today 14:05', saves: true }
  const opened = async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    screen().find(({ type, props }) => type === 'button' && props['role'] === 'tab' && textOf(props.children) === 'Library')!.props.onClick!()
  }
  const list = () => screen().find(({ type }) => type === 'LibraryList')!.props as unknown as { onOpen: (row: typeof ROW) => void; onSave: (row: typeof ROW) => void }

  it('shows the Library under its own tab, with the Details form hidden and a Close of its own', async () => {
    await opened()
    const drawn = screen()
    expect(drawn.filter(({ props }) => props['role'] === 'tab').map(({ props }) => textOf(props.children))).toEqual(['Details', 'Routines', 'Memory', 'Library'])
    expect(drawn.find(({ props }) => props['role'] === 'tabpanel')?.props['aria-label']).toBe('Library')
    expect(drawn.some(({ props }) => props['className'] === 'bot-panel off-details'), 'the Details fields are hidden').toBe(true)
    expect(textOf(drawn.find(({ type, props }) => type === 'p' && props['aria-busy'] === 'true')?.props.children)).toBe('Loading the library…')
    expect(button('Close')).toBeDefined()
  })

  it('asks main for an item by its id alone, says where a save went, and closes the panel once the item shows', async () => {
    await opened()
    list().onSave(ROW)
    await settle()
    expect(seen.commands.at(-1)).toEqual({ do: 'saveLibraryItem', bot: 'rae', id: 'hermes:/home/rae/notes.md' })
    const status = screen().find(({ type, props }) => type === 'p' && props['role'] === 'status')
    expect(textOf(status?.props.children)).toBe('Saved notes.md to /home/u/Downloads/notes.md.')
    expect(button('Upload picture'), 'a save keeps the panel open').toBeDefined()

    list().onOpen(ROW)
    await settle()
    expect(seen.commands.at(-1)).toEqual({ do: 'previewLibraryItem', bot: 'rae', id: 'hermes:/home/rae/notes.md' })
    expect(button('Upload picture'), 'the panel closed, so the pane is in view').toBeUndefined()
  })

  it("drops what the last save said once the next one starts, so an old refusal doesn't stay on screen", async () => {
    await opened()
    seen.saves = [{ ok: false, refusal: { kind: 'rejected', message: "Hermes won't send notes.md." } }, { ok: true, value: null }]
    list().onSave(ROW)
    await settle()
    const said = () => screen().filter(({ type, props }) => type === 'p' && String(props['className']).startsWith('library-note') && props['role'] !== undefined).map(({ props }) => textOf(props.children))
    expect(said()).toEqual(["Hermes won't send notes.md."])
    list().onSave(ROW)
    await settle()
    expect(said(), 'a save the user called off says nothing, and the refusal before it is gone').toEqual([])
  })
})

describe("Generate pet picture in a bot's profile", () => {
  const refused = () => screen().find(({ type, props }) => type === 'p' && props['role'] === 'alert')
  const droppedLine = () => screen().find(({ type, props }) => type === 'p' && props['role'] === 'status' && textOf(props.children).includes("wasn't kept"))
  const answer = () => {
    let settled: (outcome: unknown) => void = () => {}
    seen.drew = new Promise(resolve => { settled = resolve })
    return (outcome: unknown) => settled(outcome)
  }

  it('asks Hermes to draw one for the bot, says it is drawing while the picture buttons wait, then says why Hermes could not', async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    const settled = answer()
    button('Generate pet picture')!.props.onClick!()
    expect(seen.commands.at(-1)).toEqual({ do: 'drawBotPicture', bot: 'rae' })
    expect(['Upload picture', 'Drawing…'].map(name => button(name)!.props['disabled'])).toEqual([true, true])

    settled({ ok: false, refusal: { kind: 'rejected', message: "Hermes couldn't draw a pet: The image provider is out of credit." } })
    await settle()
    expect(button('Drawing…')).toBeUndefined()
    expect(textOf(refused()?.props.children)).toBe("Hermes couldn't draw a pet: The image provider is out of credit.")
    expect(button('Generate pet picture')!.props['disabled']).toBe(false)
  })

  it('shows nothing more once the pet is kept, and says why when it was thrown away for a picture changed meanwhile', async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    for (const [value, said] of [['dropped', "The picture changed while Hermes drew, so the pet wasn't kept."], ['kept', undefined]] as const) {
      const settled = answer()
      button('Generate pet picture')!.props.onClick!()
      settled({ ok: true, value })
      await settle()
      expect(button('Drawing…'), value).toBeUndefined()
      expect(refused(), value).toBeUndefined()
      expect(said === undefined ? droppedLine() : textOf(droppedLine()?.props.children), value).toBe(said)
    }
  })

  it('is there for the default bot too', async () => {
    seen.topics = { ...seen.topics, open: { ...OPEN, shown: { kind: 'bot', bot: 'default' as BotId, sessionId: 's1' as never } }, bots: listed(fact('default', 'Emu', { isDefault: true }), fact('rae', 'Rae')) }
    button('Details for Emu')!.props.onClick!()
    await settle()
    button('Generate pet picture')!.props.onClick!()
    expect(seen.commands.at(-1)).toEqual({ do: 'drawBotPicture', bot: 'default' })
  })
})

describe('a bot made from the New bot form', () => {
  const SAM: BotDraft = { name: 'Sam', description: '', model: null, persona: '' }
  const newBotForm = async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    button('New bot…')!.props.onClick!()
    await settle()
  }
  const lookPicker = () => screen().find(({ type }) => type === 'LookPicker')!
  const submit = () => (screen().find(({ type, props }) => type === 'BotForm' && props['title'] === 'New bot')!.props.onSubmit as unknown as (draft: BotDraft) => Promise<unknown>)(SAM)
  const asked = () => seen.commands.filter(command => command.do === 'drawBotPicture')

  it('gets a pet from Hermes once it is made with the default look', async () => {
    await newBotForm()
    seen.created = { ok: true, value: { bot: 'sam', warnings: [] } }
    await submit()
    expect(seen.commands.map(command => command.do).slice(-2)).toEqual(['createBot', 'drawBotPicture'])
    expect(asked()).toEqual([{ do: 'drawBotPicture', bot: 'sam' }])
  })

  it('keeps the look the user picked, and asks for no pet', async () => {
    await newBotForm()
    lookPicker().props.onLook!({ from: 'face', shape: 'pill', color: 'coral' })
    seen.created = { ok: true, value: { bot: 'sam', warnings: [] } }
    await submit()
    expect(seen.commands.at(-1)?.do).toBe('createBot')
    expect(asked()).toEqual([])
  })

  it('asks for no pet when Hermes did not make the bot', async () => {
    await newBotForm()
    seen.created = { ok: false, refusal: { kind: 'rejected', message: 'A bot with that name already exists.' } }
    await submit()
    expect(asked()).toEqual([])
  })
})
