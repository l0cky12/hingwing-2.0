import { NO_STATUS, type BotFacts, type BotId, type Link } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { botMenuOf, sameOwner } from '../src/renderer/bots/bot-menu'
import { fallbackOf, moreOf, openerTarget, rowOf } from '../src/renderer/bots/focus'
import { botIn, listOf } from '../src/renderer/bots/roster-view'
import { RowMenu } from '../src/renderer/bots/RowMenu'
import { botMove, botSectionItems, dropTargetOf, joinNote, SECTION_WORDS, sectionMenuOf, sectionMove, sectionOf, sectionsIn, type Hit } from '../src/renderer/bots/sections-view'
import { SectionDialog } from '../src/renderer/bots/Sections'
import { drawnAboveSection, sidebarOf } from '../src/renderer/bots/sidebar-view'
import { fact, listed } from './support/bots'

const id = (name: string) => name as BotId
const ONLINE: Link = { state: 'online' }
const DOWN: Link = { state: 'waiting' } as Link
const OFFLINE = "Highwing isn't connected to Hermes right now."
const FACTS: readonly BotFacts[] = [
  fact('default', 'Hermes', { isDefault: true }),
  fact('editor', 'Editor', { section: 'Writing' }),
  fact('copywriter', 'Copywriter', { section: 'Writing' }),
  fact('poet', 'Poet', { section: 'Writing', pinned: true }),
  fact('proofer', 'Proofer', { section: 'Writing' }),
  fact('researcher', 'Researcher', { section: 'Research' }),
  fact('ghost', 'Ghost', { section: 'Vault', hidden: true }),
  fact('scout', 'Scout')
]
const bots = listed(...FACTS)
const view = sidebarOf(listOf(bots, null), false, null)
const bot = (name: string) => botIn(bots, id(name)) ?? (() => { throw new Error(`no bot ${name}`) })()

describe("a bot's section", () => {
  it('lists every section Hermes holds a bot in, even one whose bots are all hidden, and finds the one a bot is in', () => {
    expect(sectionsIn(bots)).toEqual(['Writing', 'Research', 'Vault'])
    expect(sectionsIn(undefined)).toEqual([])
    expect(sectionOf(bots, id('poet'))).toBe('Writing')
    expect(sectionOf(bots, id('scout'))).toBeNull()
    expect(sectionOf(bots, id('default')), 'the default bot is above every section').toBeNull()
  })

  it("offers each section with the bot's own checked, then New section… and Remove from section", () => {
    const { section } = botSectionItems(view, bots, bot('editor'), ONLINE)
    expect(section.block).toBeNull()
    expect(section.choices).toEqual([
      { label: 'Writing', checked: true, pick: { to: 'section', name: 'Writing' } },
      { label: 'Research', checked: false, pick: { to: 'section', name: 'Research' } },
      { label: 'Vault', checked: false, pick: { to: 'section', name: 'Vault' } },
      { label: 'New section…', pick: { to: 'new' } },
      { label: 'Remove from section', pick: { to: 'none' } }
    ])
  })

  it('checks no section and turns Remove from section off for a bot in none', () => {
    const { choices = [] } = botSectionItems(view, bots, bot('scout'), ONLINE).section
    expect(choices.filter(choice => choice.checked)).toEqual([])
    expect(choices.at(-1)).toEqual({ label: 'Remove from section', pick: { to: 'none' }, disabled: true })
  })

  it('turns Section off with the reason while the link is down, and leaves the two moves on', () => {
    for (const link of [DOWN, undefined]) {
      const items = botSectionItems(view, bots, bot('copywriter'), link)
      expect(items.section.block).toBe(OFFLINE)
      expect([items.up.block, items.down.block]).toEqual([null, null])
    }
  })

  it('draws the choices beside Section as radio items, and no choices while Section is off', () => {
    const menu = (link: Link) => renderToStaticMarkup(
      <RowMenu
        name="Editor" items={botMenuOf(bot('editor'), 'section', false, true, NO_STATUS, botSectionItems(view, bots, bot('editor'), link))} more={{ to: 'more', bot: id('editor') }}
        anchor={() => ({ at: 'point', x: 0, y: 0 })} onChoose={() => {}} onBlocked={() => {}} onClose={() => {}}
      />
    )
    expect(menu(ONLINE)).toMatch(/<button[^>]*role="menuitem"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"[^>]*>(?:(?!<\/button>).)*Section/)
    expect(menu(DOWN)).toMatch(new RegExp(`<button[^>]*role="menuitem"[^>]*title="${OFFLINE.replace("'", '&#x27;')}"[^>]*aria-disabled="true"[^>]*>(?:(?!</button>).)*Section`))
    expect(menu(DOWN)).not.toMatch(/aria-haspopup="menu"/)
  })
})

describe('moving a bot or a section', () => {
  it('moves a bot beside the row drawn above or below it, skipping the pinned bot between them', () => {
    expect(botMove(view, id('copywriter'), 'up')).toEqual({ beside: 'editor', side: 'before' })
    expect(botMove(view, id('copywriter'), 'down'), 'Poet is pinned, so Proofer is the row below').toEqual({ beside: 'proofer', side: 'after' })
    expect(botMove(view, id('editor'), 'up')).toBeNull()
    expect(botMove(view, id('proofer'), 'down')).toBeNull()
    expect(botMove(view, id('poet'), 'up'), 'a pinned bot is drawn under no section').toBeNull()
  })

  it('moves a bot among the rows a search left', () => {
    const found = sidebarOf(listOf(bots, 'e'), false, null)
    expect(botMove(found, id('proofer'), 'up'), 'Copywriter matches too').toEqual({ beside: 'copywriter', side: 'before' })
    const fewer = sidebarOf(listOf(bots, 'ro'), false, null)
    expect(botMove(fewer, id('proofer'), 'up')).toBeNull()
  })

  it('says why a move at either end does nothing, naming the heading', () => {
    expect(botSectionItems(view, bots, bot('editor'), ONLINE).up.block).toBe('Editor is already first in Writing.')
    expect(botSectionItems(view, bots, bot('proofer'), ONLINE).down.block).toBe('Proofer is already last in Writing.')
    expect(botSectionItems(view, bots, bot('scout'), ONLINE).up.block).toBe('Scout is already first in Unassigned.')
  })

  it('moves a section among the sections drawn, never past Unassigned', () => {
    expect(sectionMove(view, 'Research', 'up')).toEqual({ beside: 'Writing', side: 'before' })
    expect(sectionMove(view, 'Writing', 'down')).toEqual({ beside: 'Research', side: 'after' })
    expect(sectionMove(view, 'Writing', 'up')).toBeNull()
    expect(sectionMove(view, 'Research', 'down'), 'Vault is not drawn and Unassigned stays last').toBeNull()
  })
})

describe("a section heading's menu", () => {
  const labels = (section: string, link: Link | undefined) => sectionMenuOf(view, section, link).map(group => group.map(item => [item.label, item.block]))

  it('offers Rename…, Move up and Move down, then Delete section…', () => {
    expect(sectionMenuOf(view, 'Research', ONLINE).map(group => group.map(item => item.label))).toEqual([['Rename…'], ['Move up', 'Move down'], ['Delete section…']])
  })

  it('blocks a move at either end in words, and Rename… and Delete section… while the link is down', () => {
    expect(labels('Writing', ONLINE)).toEqual([[['Rename…', null]], [['Move up', 'Writing is already the first section.'], ['Move down', null]], [['Delete section…', null]]])
    expect(labels('Research', DOWN)).toEqual([[['Rename…', OFFLINE]], [['Move up', null], ['Move down', 'Research is already the last section.']], [['Delete section…', OFFLINE]]])
  })

  it('is its own menu owner, opened from and closed back onto the ⋯ beside the heading', () => {
    const owner = { kind: 'section', section: 'Writing' } as const
    expect(sameOwner(owner, { kind: 'section', section: 'Writing' })).toBe(true)
    expect(sameOwner(owner, { kind: 'section', section: 'Research' })).toBe(false)
    expect(sameOwner(owner, { kind: 'bot', bot: id('Writing') }), 'a bot named as the section is another owner').toBe(false)
    expect(rowOf(owner)).toEqual({ to: 'section-more', section: 'Writing' })
    expect(moreOf(owner)).toEqual(rowOf(owner))
    expect(openerTarget({ owner, opener: { by: 'keys' }, above: '', scrolled: 0 })).toEqual({ to: 'section-more', section: 'Writing' })
    expect(fallbackOf({ to: 'section-more', section: 'Gone' }, view)[1], 'a heading that left gives focus to the first row').toEqual({ to: 'row', bot: 'default' })
  })

  it('closes when its heading moves, and not when a row under it changes', () => {
    const above = (facts: readonly BotFacts[]) => drawnAboveSection(sidebarOf(listOf(listed(...facts), null), false, null), 'Research')
    expect(above(FACTS)).not.toBeNull()
    expect(above(FACTS.filter(held => held.id !== 'copywriter')), 'a row above it left').not.toBe(above(FACTS))
    expect(above([...FACTS, fact('intern', 'Intern', { section: 'Research' })]), 'a row joined it').toBe(above(FACTS))
    expect(above(FACTS.filter(held => held.section !== 'Research'))).toBeNull()
  })
})

describe('naming a section', () => {
  const dialog = (current: string | null, note: string | null = null) => renderToStaticMarkup(
    <SectionDialog title={current === null ? 'New section' : 'Rename section'} submitLabel="Save" current={current} noteOf={() => note} onSubmit={() => {}} onClose={() => {}} />
  )

  it('says the bots join a section that already has the typed name, so a rename that stopped halfway can be finished', () => {
    expect(joinNote(' Research ', 'Writing', sectionsIn(bots))).toBe('There is already a section named Research. The bots in Writing join it.')
    expect(joinNote('Research', null, sectionsIn(bots))).toBe('There is already a section named Research. The bot joins it.')
    expect(joinNote('Writing', 'Writing', sectionsIn(bots))).toBeNull()
    expect(joinNote('Drafts', 'Writing', sectionsIn(bots))).toBeNull()
  })

  it('keeps Save off for a blank name and for the name the section has, and on under a note', () => {
    expect(dialog(null)).toMatch(/<button type="submit" class="primary" disabled="">Save<\/button>/)
    expect(dialog('Writing')).toMatch(/<button type="submit" class="primary" disabled="">/)
    const joining = renderToStaticMarkup(
      <SectionDialog title="New section" submitLabel="Create" current={null} noteOf={() => 'There is already a section named Research. The bot joins it.'} onSubmit={() => {}} onClose={() => {}} />
    )
    expect(joining).toContain('There is already a section named Research. The bot joins it.')
    expect(joining).toMatch(/<input[^>]*aria-describedby="[^"]+-note"/)
  })

  it('says what each change did in the status line', () => {
    expect(SECTION_WORDS.filed('Scout', 'Research')).toBe('Filed Scout under Research.')
    expect(SECTION_WORDS.unfiled('Editor')).toBe('Moved Editor to Unassigned.')
    expect(SECTION_WORDS.renamed('Writing', 'Drafts')).toBe('Renamed Writing to Drafts.')
    expect(SECTION_WORDS.deleted('Writing')).toBe('Deleted Writing. Its bots are under Unassigned.')
    expect(SECTION_WORDS.moved('Research', 'up')).toBe('Moved Research up.')
  })
})

describe('dropping a dragged bot', () => {
  const over = (hit: Partial<Hit>): Hit => ({ row: null, heading: null, ...hit })
  const row = (name: string, key: string, down: number) => over({ row: { bot: id(name), key, down } })
  const WRITING = 'section:Writing'

  it('lands before a row under its own heading from the top half of that row, and after it from the bottom half', () => {
    expect(dropTargetOf(id('proofer'), WRITING, row('editor', WRITING, 0.2))).toEqual({ on: 'row', bot: 'editor', side: 'before' })
    expect(dropTargetOf(id('editor'), WRITING, row('copywriter', WRITING, 0.7))).toEqual({ on: 'row', bot: 'copywriter', side: 'after' })
  })

  it('is filed under another heading from that heading or any row under it', () => {
    expect(dropTargetOf(id('editor'), WRITING, over({ heading: 'section:Research' }))).toEqual({ on: 'heading', key: 'section:Research' })
    expect(dropTargetOf(id('editor'), WRITING, row('researcher', 'section:Research', 0.9))).toEqual({ on: 'heading', key: 'section:Research' })
    expect(dropTargetOf(id('editor'), WRITING, over({ heading: 'unassigned' }))).toEqual({ on: 'heading', key: 'unassigned' })
  })

  it('has no target over its own row, its own heading or anything else', () => {
    expect(dropTargetOf(id('editor'), WRITING, row('editor', WRITING, 0.5))).toBeNull()
    expect(dropTargetOf(id('editor'), WRITING, over({ heading: WRITING }))).toBeNull()
    expect(dropTargetOf(id('editor'), WRITING, over({}))).toBeNull()
  })
})
