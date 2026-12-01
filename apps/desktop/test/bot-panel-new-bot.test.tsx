import type { BotDraft, BotId, BotStart, OpenChat } from '@highwing/hermes/domain'
import { FRESH_START } from '@highwing/hermes/domain'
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
const seen = vi.hoisted(() => ({ topics: {} as Record<string, unknown>, commands: [] as WindowCommand[], edited: null as Promise<unknown> | null, created: null as unknown, saves: [] as unknown[], drew: null as Promise<unknown> | null, epochs: [] as number[], pets: null as unknown, sketched: null as Promise<unknown> | null, used: null as unknown }))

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
    if (command.do === 'pets' && seen.pets !== null) return seen.pets
    if (command.do === 'sketchBotPets' && seen.sketched !== null) return seen.sketched
    if (command.do === 'useBotPet' && seen.used !== null) return seen.used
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
  readonly onCreate?: (draft: BotDraft, picture: string, start?: BotStart) => Promise<unknown>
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
  Array.isArray(node) ? node.map(textOf).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : isValidElement(node) ? textOf((node.props as Props).children) : ''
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
  seen.pets = null
  seen.sketched = null
  seen.used = null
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
    await drawn.find(({ type }) => type === 'NewBotForm')!.props.onCreate!(draft, 'data:image/png;base64,', FRESH_START)
    expect(seen.commands.at(-1)).toEqual({ do: 'createBot', draft, picture: 'data:image/png;base64,', start: FRESH_START })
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
    seen.created = { ok: true, value: { bot: 'sam', warnings: ["Highwing couldn't save the picture."], unready: null } }
    const form = screen().find(({ type }) => type === 'NewBotForm')!
    await form.props.onCreate!({ name: 'Sam', description: '', model: null, persona: '' }, 'data:image/png;base64,')
    form.props.onClose!()

    const drawn = screen()
    expect(drawn.some(({ type }) => type === 'NewBotForm'), 'the form closed').toBe(false)
    const warned = drawn.find(({ type, props }) => type === 'p' && props['role'] === 'status' && textOf(props.children).includes('warning'))
    expect(textOf(warned?.props.children)).toBe("Hermes made sam, with a warning: Highwing couldn't save the picture.")
  })

  it("starts a new bot from another bot's setup, keeping the keys apart when asked", async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    button('New bot…')!.props.onClick!()
    await settle()
    const field = (id: string) => screen().filter(({ props }) => props['id'] === id).at(-1)!
    const switchOf = (words: string) => screen().find(({ type, props }) => type === 'label' && textOf(props.children).includes(words))
    const start = field('id-start')
    const options = screen().filter(({ type }) => type === 'option').map(({ props }) => [props['value'], textOf(props.children)])
    expect(options.slice(options.findIndex(([, words]) => words === 'A fresh bot'))).toEqual([['', 'A fresh bot'], ['rae', 'Rae']])
    expect(switchOf('Skip bundled skills'), 'a fresh bot can skip the bundled skills').toBeDefined()

    start.props.onChange!({ target: { value: 'rae' } })
    expect(switchOf('Skip bundled skills'), 'a copy takes the source skills').toBeUndefined()
    expect(screen().some(({ type, props }) => type === 'option' && textOf(props.children) === "Rae's model")).toBe(true)
    expect(field('id-persona').props['placeholder']).toBe("Rae's persona")
    const share = screen().find(({ type, props }) => type === 'input' && props['type'] === 'checkbox')!
    expect(share.props['checked']).toBe(true)
    expect(textOf(screen().find(({ props }) => props['id'] === 'id-share')!.props.children)).toContain('none of its main keys, logins or model')
    ;(share.props.onChange as (event: unknown) => void)({ target: { checked: false } })

    field('id-name').props.onChange!({ target: { value: 'Sam' } })
    seen.created = { ok: true, value: { bot: 'sam', warnings: [], unready: null } }
    screen().filter(({ type }) => type === 'form').at(-1)!.props.onSubmit!({ preventDefault: () => {} })
    await settle()
    expect(seen.commands.find(command => command.do === 'createBot')).toMatchObject({ start: { from: 'bot', bot: 'rae', shareKeys: false } })
  })

  it('says in the panel when the new bot has no model it can use yet', async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    button('New bot…')!.props.onClick!()
    await settle()
    seen.created = { ok: true, value: { bot: 'sam', warnings: [], unready: 'No usable credentials found for acme.' } }
    await screen().find(({ type }) => type === 'NewBotForm')!.props.onCreate!({ name: 'Sam', description: '', model: null, persona: '' }, 'data:image/png;base64,')
    const warned = screen().find(({ type, props }) => type === 'p' && props['role'] === 'status' && textOf(props.children).includes('sam'))
    expect(textOf(warned?.props.children)).toBe('sam has no model it can use yet. No usable credentials found for acme.')
    expect(button('Edit sam…'), 'no Edit… until the roster lists the new bot').toBeUndefined()

    seen.topics = { ...seen.topics, bots: listed(fact('rae', 'Rae'), fact('sam', 'sam')) }
    button('Edit sam…')!.props.onClick!()
    await settle()
    expect(seen.commands.at(-1)).toEqual({ do: 'describeBot', bot: 'sam' })
    expect(button('Upload picture'), "the panel is open on the new bot's details").toBeDefined()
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

describe("Choose a pet and Draw a pet in a bot's profile", () => {
  const TABBY = { slug: 'tabby', name: 'Tabby', url: 'https://cdn.petdex.dev/curated/tabby/spritesheet.webp' }
  const PICTURE = 'data:image/png;base64,iVBORw0KGgo='
  const sketches = (...ids: readonly string[]) => ids.map(id => ({ id, picture: PICTURE }))
  const heading = () => textOf(screen().filter(({ type }) => type === 'h2').at(-1)?.props.children)
  const alert = () => textOf(screen().find(({ type, props }) => type === 'p' && props['role'] === 'alert')?.props.children)
  const status = () => screen().filter(({ type, props }) => type === 'p' && props['role'] === 'status').map(({ props }) => textOf(props.children)).filter(words => words !== '')
  const asked = (verb: WindowCommand['do']) => seen.commands.filter(command => command.do === verb)
  const windowCancel = () => buttons('Cancel').at(-1)!
  const opened = async (name: string) => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    button(name)!.props.onClick!()
    await settle()
  }
  const answer = () => {
    let settled: (outcome: unknown) => void = () => {}
    seen.sketched = new Promise(resolve => { settled = resolve })
    return (outcome: unknown) => settled(outcome)
  }
  const box = () => screen().find(({ type, props }) => type === 'textarea' && props['aria-label'] === 'Describe the pet')!
  const typeWords = (words: string) => {
    ;(box().props['onFocus'] as () => void)()
    box().props.onChange!({ target: { value: words } })
  }

  it('offers both beside Upload picture, each opening a window', async () => {
    button('Details for Rae')!.props.onClick!()
    await settle()
    for (const name of ['Choose a pet', 'Draw a pet']) {
      expect(button(name)?.props['aria-haspopup'], name).toBe('dialog')
      expect(button(name)?.props['disabled'], name).toBe(false)
    }
    expect(button('Generate pet picture')).toBeUndefined()
  })

  it("lists the gallery, and a picked pet is saved once, by name, on the editor's connection, then the window closes", async () => {
    seen.pets = { ok: true, value: [TABBY] }
    await opened('Choose a pet')
    expect(heading()).toBe('Choose a pet')
    expect(asked('pets')).toHaveLength(1)
    ;(screen().find(({ type, props }) => type === 'PetTile' && (props['pet'] as typeof TABBY).slug === 'tabby')!.props['onPick'] as (picture: string) => void)(PICTURE)
    await settle()
    expect(asked('useBotPet')).toEqual([{ do: 'useBotPet', bot: 'rae', pet: { from: 'gallery', slug: 'tabby', url: TABBY.url } }])
    expect(seen.epochs.at(-1)).toBe(0)
    expect(heading(), 'the window closed').toBe('Rae')
  })

  it('saves nothing when Choose a pet is cancelled', async () => {
    seen.pets = { ok: true, value: [TABBY] }
    await opened('Choose a pet')
    windowCancel().props.onClick!()
    await settle()
    expect(asked('useBotPet')).toEqual([])
    expect(heading()).toBe('Rae')
    expect(button('Upload picture')?.props['disabled']).toBe(false)
  })

  it('keeps the window open with Hermes\'s words when the pick is refused', async () => {
    seen.pets = { ok: true, value: [TABBY] }
    seen.used = { ok: false, refusal: { kind: 'rejected', message: 'Hermes has no picture of that pet yet. Choose another.' } }
    await opened('Choose a pet')
    ;(screen().find(({ type }) => type === 'PetTile')!.props['onPick'] as (picture: string) => void)(PICTURE)
    await settle()
    expect(heading()).toBe('Choose a pet')
    expect(alert()).toBe('Hermes has no picture of that pet yet. Choose another.')
  })

  it("draws from the bot's name and description on Auto, and from the typed words on Describe, which can't draw with nothing typed", async () => {
    seen.sketched = Promise.resolve({ ok: true, value: sketches('1') })
    await opened('Draw a pet')
    expect(heading()).toBe('Draw a pet')
    button('Draw')!.props.onClick!()
    await settle()
    expect(asked('sketchBotPets').at(-1)).toEqual({ do: 'sketchBotPets', bot: 'rae', idea: { from: 'bot' } })

    typeWords('   ')
    expect(button('Draw more')?.props['disabled'], 'nothing typed').toBe(true)
    typeWords('  a small blue fox with goggles ')
    expect(button('Draw more')?.props['disabled']).toBe(false)
    button('Draw more')!.props.onClick!()
    await settle()
    expect(asked('sketchBotPets').at(-1)).toEqual({ do: 'sketchBotPets', bot: 'rae', idea: { from: 'words', words: 'a small blue fox with goggles' } })
  })

  it('shows four drawing tiles while Hermes draws, then the pets it drew, and saves nothing until one is clicked', async () => {
    await opened('Draw a pet')
    const settled = answer()
    button('Draw')!.props.onClick!()
    const drawing = screen()
    expect(drawing.filter(({ type, props }) => type === 'span' && props['className'] === 'pet-draft drawing')).toHaveLength(4)
    expect(status()).toEqual(['Hermes is drawing 4 pets. This can take a minute.'])
    expect(button('Drawing…')?.props['disabled']).toBe(true)

    settled({ ok: true, value: sketches('1', '2', '3', '4') })
    await settle()
    expect(['Pet 1', 'Pet 2', 'Pet 3', 'Pet 4'].map(name => button(name)?.props['disabled'])).toEqual([false, false, false, false])
    expect(screen().some(({ props }) => props['className'] === 'pet-draft drawing')).toBe(false)
    expect(status()).toEqual(['Hermes drew 4 pets. Click one to use it.'])

    const more = answer()
    button('Draw more')!.props.onClick!()
    more({ ok: true, value: sketches('5', '6', '7') })
    await settle()
    expect(button('Pet 7'), 'a second draw adds to the first').toBeDefined()
    expect(status()).toEqual(['Hermes drew 3 of 4 pets. Click one to use it.'])
    expect(asked('useBotPet'), 'nothing saved yet').toEqual([])

    button('Pet 2')!.props.onClick!()
    await settle()
    expect(asked('useBotPet')).toEqual([{ do: 'useBotPet', bot: 'rae', pet: { from: 'drawn', sketch: '2' } }])
    expect(heading(), 'the window closed').toBe('Rae')
  })

  it('saves nothing when Draw a pet is cancelled after Hermes drew', async () => {
    seen.sketched = Promise.resolve({ ok: true, value: sketches('1') })
    await opened('Draw a pet')
    button('Draw')!.props.onClick!()
    await settle()
    windowCancel().props.onClick!()
    await settle()
    expect(asked('useBotPet')).toEqual([])
    expect(heading()).toBe('Rae')
  })

  it("says a Hermes without pets can't list or draw them, and leaves the other picture buttons working", async () => {
    seen.pets = { ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't list pets." } }
    await opened('Choose a pet')
    expect(alert()).toBe("This Hermes can't list pets.")
    windowCancel().props.onClick!()

    seen.sketched = Promise.resolve({ ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't draw pets." } })
    button('Draw a pet')!.props.onClick!()
    button('Draw')!.props.onClick!()
    await settle()
    expect(alert()).toBe("This Hermes can't draw pets.")
    expect(button('Draw')?.props['disabled'], 'Auto can be asked again').toBe(false)
    windowCancel().props.onClick!()

    expect(['Upload picture', 'Choose a pet', 'Draw a pet'].map(name => button(name)?.props['disabled'])).toEqual([false, false, false])
    expect(asked('useBotPet')).toEqual([])
  })

  it('is there for the default bot too', async () => {
    seen.topics = { ...seen.topics, open: { ...OPEN, shown: { kind: 'bot', bot: 'default' as BotId, sessionId: 's1' as never } }, bots: listed(fact('default', 'Emu', { isDefault: true }), fact('rae', 'Rae')) }
    seen.sketched = Promise.resolve({ ok: true, value: sketches('1') })
    button('Details for Emu')!.props.onClick!()
    await settle()
    button('Draw a pet')!.props.onClick!()
    button('Draw')!.props.onClick!()
    expect(seen.commands.at(-1)).toEqual({ do: 'sketchBotPets', bot: 'default', idea: { from: 'bot' } })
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
    seen.created = { ok: true, value: { bot: 'sam', warnings: [], unready: null } }
    await submit()
    expect(seen.commands.map(command => command.do).slice(-2)).toEqual(['createBot', 'drawBotPicture'])
    expect(asked()).toEqual([{ do: 'drawBotPicture', bot: 'sam' }])
  })

  it('keeps the look the user picked, and asks for no pet', async () => {
    await newBotForm()
    lookPicker().props.onLook!({ from: 'face', shape: 'pill', color: 'coral' })
    seen.created = { ok: true, value: { bot: 'sam', warnings: [], unready: null } }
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
