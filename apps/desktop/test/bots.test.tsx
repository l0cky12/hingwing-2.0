import { BOT_TONES, botsIn, NO_STATUS, type BotActivity, type BotId, type BotStatus, type BotStatuses, type Bots, type GroupId, type Groups, type Link, type MemberId, type OpenChat, type SessionId } from '@highwing/hermes/domain'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BotsPanel } from '../src/renderer/bots/Bots'
import { afterDelete, botMenuOf, type BotDelete } from '../src/renderer/bots/bot-menu'
import { BotDeleteDialog } from '../src/renderer/bots/DeleteDialog'
import type { LookCalls } from '../src/renderer/bots/LookPicker'
import { RowMenu } from '../src/renderer/bots/RowMenu'
import type { SectionCalls } from '../src/renderer/bots/sections-view'
import { APPROVED, fact, listed } from './support/bots'

const AT_LAUNCH: OpenChat = { shown: { kind: 'bot', bot: 'default' as BotId, sessionId: 's1' as SessionId }, opening: null, missing: null }
const ONLINE: Link = { state: 'online' }
const NO_GROUPS: Groups = { state: 'listed', driver: true, seatable: null, rows: [] }
const NO_LOOKS: LookCalls = {
  canGenerate: async () => ({ ok: true, value: false }), generate: async () => ({ ok: true, value: '' }), choose: async () => ({ ok: true, value: 'cancelled' }),
  pets: async () => ({ ok: true, value: [] }), petPicture: async () => ({ ok: true, value: null })
}
const LANDED = async () => ({ ok: true as const, value: { edition: 2 } })
const NO_SECTION_CALLS: SectionCalls = { file: LANDED, refile: LANDED, placeBot: LANDED, placeSection: LANDED }
const showing = (
  bots: Bots | undefined, open: OpenChat | undefined, link: Link | undefined = ONLINE, groups: Groups | undefined = NO_GROUPS, activity: BotStatuses | undefined = {},
  drafts: ReadonlyMap<BotId, string> = new Map(), compact = false
) =>
  renderToStaticMarkup(
    <BotsPanel
      compact={compact} onCompact={() => {}} bots={bots} open={open} link={link} groups={groups} activity={activity} drafts={drafts} onOpen={async () => ({ ok: true, value: null })} onNewChat={() => {}} onNew={async () => ({ ok: true, value: null })}
      onMark={async () => ({ ok: true, value: { edition: 2 } })} sections={NO_SECTION_CALLS} onSwitch={async () => ({ ok: true, value: undefined })}
      onCreate={async () => ({ ok: true, value: { bot: 'rae' as BotId, warnings: [] } })} onCreateGroup={async () => ({ ok: true, value: undefined })} onOpenGroup={() => {}}
      onRenameGroup={async () => ({ ok: true, value: undefined })} onDeleteGroup={async () => ({ ok: true, value: undefined })}
      onCanDeleteBots={async () => ({ ok: true, value: true })} onDeleteBot={async bot => ({ ok: true, value: { bot, retry: null } })}
      onModels={async () => ({ ok: true, value: { options: [], fallback: null } })}
      onDescribe={async bot => ({ ok: true, value: { bot, name: 'Rae', description: '', persona: '', revision: 2 } })} onEdit={async () => ({ ok: true, value: undefined })}
      onPickPicture={async () => ({ ok: true, value: 'cancelled' })} onRemovePicture={async () => ({ ok: true, value: undefined })} onDrawPicture={async () => ({ ok: true, value: 'kept' })} looks={NO_LOOKS}
      onSketchPets={async () => ({ ok: true, value: [] })} onUsePet={async () => ({ ok: true, value: undefined })} pets={NO_LOOKS}
    />
  )
const render = (bots: Bots | undefined) => showing(bots, AT_LAUNCH)
const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1]
const buttons = (markup: string) => markup.match(/<button[^>]*>/g) ?? []
const named = (markup: string, label: string) => buttons(markup).find(tag => attr(tag, 'aria-label') === label)
const marked = (html: string, name: string) => buttons(html).filter(tag => attr(tag, name) !== undefined).map(tag => attr(tag, 'aria-label'))
const idsIn = (markup: string) => Array.from(markup.matchAll(/ id="([^"]*)"/g), ([, id]) => id)

describe('the bots sidebar', () => {
  const markup = render(APPROVED)

  it('is one landmark named Bots, with nothing the chat column looks for by name', () => {
    expect(markup.match(/<aside[^>]*>/g)).toHaveLength(1)
    expect(attr(markup.match(/<aside[^>]*>/)![0], 'aria-label')).toBe('Bots')
    expect(markup).not.toMatch(/<footer|id="scroll"/)
  })

  it("names each row by its bot, and the default bot as the default bot, each followed by its More button", () => {
    expect(buttons(markup).map(tag => attr(tag, 'aria-label'))).toEqual([
      'Search bots', 'New', 'Compact sidebar', 'Emu, default bot', 'More for Emu', 'More for section New section', 'dr eggbot', 'More for dr eggbot', 'Research', 'More for Research',
      'Timothy · CEO', 'More for Timothy · CEO', 'Hermes', 'More for Hermes', 'highwing', 'More for highwing'
    ])
    expect(markup).toMatch(/<h3>New section<\/h3>.*<h3>Unassigned<\/h3>/s)
  })

  it('keeps each More button beside its row, never inside it, as a closed menu button', () => {
    expect(markup).not.toMatch(/<button(?:(?!<\/button>)[\s\S])*<button/)
    const more = buttons(markup).filter(tag => attr(tag, 'class') === 'bot-more')
    expect(more).toHaveLength(7)
    expect(more.every(tag => attr(tag, 'aria-haspopup') === 'menu' && attr(tag, 'aria-expanded') === 'false')).toBe(true)
    expect(markup, 'no menu is drawn until one is opened').not.toContain('role="menu"')
  })

  it('keeps an empty live region in the page, so a screen reader hears it fill', () => {
    expect(markup).toContain('<p class="bots-note bots-said" role="status"></p>')
  })

  it("draws a bot's letter while its picture has not loaded", () => {
    const pictured = render(listed(fact('rae', 'Rae', { picture: true })))
    expect(pictured).toMatch(/<span class="avatar tone-slate"[^>]*>R<\/span>/)
    expect(pictured).not.toContain('<img')
  })

  it('marks the bot of the open chat as the current one, and no other', () => {
    expect(marked(markup, 'aria-current')).toEqual(['Emu, default bot'])
    const research: OpenChat = { shown: { kind: 'bot', bot: 'research' as BotId, sessionId: null }, opening: null, missing: null }
    expect(marked(showing(APPROVED, research), 'aria-current')).toEqual(['Research'])
    expect(marked(showing(APPROVED, { shown: { kind: 'chat', bot: null, sessionId: 's1' as SessionId }, opening: null, missing: null }), 'aria-current')).toEqual([])
    expect(marked(showing(APPROVED, undefined), 'aria-current')).toEqual([])
  })

  it('marks the bot a click is waiting on as busy, and keeps the open chat current meanwhile', () => {
    const waiting = showing(APPROVED, { ...AT_LAUNCH, opening: { kind: 'bot', bot: 'timothy' as BotId } })
    expect(marked(waiting, 'aria-busy')).toEqual(['Timothy · CEO'])
    expect(marked(waiting, 'aria-current')).toEqual(['Emu, default bot'])
    expect(markup, 'no refusal is shown before one happens').not.toMatch(/role="alert"/)
  })

  it('describes each row by its preview, or by having no messages', () => {
    const timothy = attr(named(markup, 'Timothy · CEO')!, 'aria-describedby')
    expect(markup).toContain(`id="${timothy}">Should I start building Launch<`)
    const fresh = render(listed(fact('fresh', 'Fresh')))
    expect(fresh).toContain(`id="${attr(named(fresh, 'Fresh')!, 'aria-describedby')}">No messages yet<`)
  })

  it("describes a bot by the first line of its unsent draft, and by its preview once the draft is gone", () => {
    const describing = (html: string, label: string) =>
      new RegExp(`id="${attr(named(html, label)!, 'aria-describedby')}">(.*?)</span></span>`).exec(html)?.[1]?.replace(/<[^>]*>/g, '')
    const drafted = showing(APPROVED, AT_LAUNCH, ONLINE, NO_GROUPS, {}, new Map([['timothy' as BotId, 'Ship the launch post\nthen the email']]))
    expect(describing(drafted, 'Timothy · CEO')).toBe('Draft: Ship the launch post')
    expect(describing(render(APPROVED), 'Timothy · CEO')).toBe('Should I start building Launch')
  })

  it('has one plus, a closed menu button named New, whatever the link says, and draws no dialog until a row is picked', () => {
    for (const [bots, link] of [[APPROVED, ONLINE], [undefined, undefined], [{ state: 'offline' }, { state: 'connecting', attempt: 2 }]] as [Bots | undefined, Link | undefined][]) {
      const tag = named(showing(bots, AT_LAUNCH, link), 'New')!
      expect([attr(tag, 'aria-haspopup'), attr(tag, 'aria-expanded'), attr(tag, 'aria-disabled')]).toEqual(['menu', 'false', undefined])
    }
    expect(markup).not.toMatch(/<dialog|role="menu"/)
  })

  it('gives a bot whose profile name holds a space one id to be described by', () => {
    const spaced = render(listed(fact('night shift', 'Night shift', { preview: 'Two alerts overnight.' }), fact('night', 'Night')))
    const described = attr(named(spaced, 'Night shift')!, 'aria-describedby')!
    expect(described).not.toMatch(/\s/)
    expect(spaced).toContain(`id="${described}">Two alerts overnight.<`)
    expect(new Set(idsIn(spaced)).size, 'every id is used once').toBe(idsIn(spaced).length)
  })

  it('is busy with an empty list while loading, and says why when there is no roster', () => {
    for (const bots of [undefined, { state: 'loading' } as const]) {
      expect(render(bots)).toMatch(/<div class="bots-list" aria-busy="true"><\/div>/)
    }
    expect(render({ state: 'unsupported' })).toMatch(/<div class="bots-list"><p[^>]* role="status">This Hermes can&#x27;t list its bots\.<\/p><\/div>/)
  })

  const seat = (bot: string, handle = bot) => ({ id: bot as MemberId, bot: bot as BotId, handle, name: handle })
  const groups = (...rows: [string, string, ...ReturnType<typeof seat>[]][]): Groups =>
    ({ state: 'listed', driver: true, seatable: null, rows: rows.map(([id, name, ...members]) => ({ id: id as GroupId, name, members, answering: [] })) })
  const section = (html: string) => /<section><h3>Group chats<\/h3>(.*?)<\/section>/s.exec(html)?.[1] ?? null
  const rowsIn = (html: string) => Array.from((section(html) ?? '').matchAll(/<div class="bot-row">(.*?)<\/div>/gs), ([, row]) => row!)
  const textOf = (row: string) => Array.from(row.matchAll(/<span class="bot-(?:name|preview)(?: live)?"[^>]*>([^<]*)</g), ([, text]) => text)
  const IN_PLAN: OpenChat = { shown: { kind: 'group', group: 'plan' as GroupId, over: 'default' as BotId }, opening: null, missing: null }

  it("lists the group chats between the default bot and the sections, each named and followed by its members' names", () => {
    const html = showing(APPROVED, AT_LAUNCH, ONLINE, groups(['plan', 'Launch plan', seat('default', 'emu'), seat('research'), seat('timothy')], ['ops', 'Ops', seat('highwing'), seat('hermes-dev')]))
    expect(html).toMatch(/class="bot-row bot-row-feature".*<h3>Group chats<\/h3>.*<h3>New section<\/h3>/s)
    expect(rowsIn(html).map(textOf)).toEqual([['Launch plan', 'Emu, Research and Timothy · CEO'], ['Ops', 'highwing and Hermes']])
  })

  it('makes each group a button named for the group and its members, described by its second line', () => {
    const html = showing(APPROVED, AT_LAUNCH, ONLINE, groups(['plan', 'Launch plan', seat('default', 'emu'), seat('research'), seat('timothy')]))
    const [tag] = buttons(section(html) ?? '')
    expect(attr(tag!, 'aria-label')).toBe('Launch plan, group chat with Emu, Research and Timothy · CEO')
    expect(html).toContain(`id="${attr(tag!, 'aria-describedby')}">Emu, Research and Timothy · CEO<`)
    expect(attr(tag!, 'aria-current')).toBeUndefined()
  })

  it('follows each group with its own More button, beside the row and never inside it, as a closed menu button', () => {
    const html = showing(APPROVED, AT_LAUNCH, ONLINE, groups(['plan', 'Launch plan', seat('default', 'emu'), seat('research')], ['ops', 'Ops', seat('highwing'), seat('hermes-dev')]))
    const inGroups = buttons(section(html) ?? '')
    expect(inGroups.map(tag => attr(tag, 'aria-label'))).toEqual(['Launch plan, group chat with Emu and Research', 'More for Launch plan', 'Ops, group chat with highwing and Hermes', 'More for Ops'])
    expect(section(html)).not.toMatch(/<button(?:(?!<\/button>)[\s\S])*<button/)
    const more = inGroups.filter(tag => attr(tag, 'class') === 'bot-more')
    expect(more.every(tag => attr(tag, 'aria-haspopup') === 'menu' && attr(tag, 'aria-expanded') === 'false')).toBe(true)
    expect(more.map(tag => attr(tag, 'data-group-more')), 'kept apart from the bots\' More buttons').toEqual(['plan', 'ops'])
  })

  it("marks the open group's row as the current one, and no bot's, and says in the signal colour who is answering", () => {
    const answering: Groups = { state: 'listed', driver: true, seatable: null, rows: [{ id: 'plan' as GroupId, name: 'Launch plan', members: [seat('default'), seat('research')], answering: [{ member: 'research' as MemberId, doing: 'thinking', tool: null }] }] }
    const html = showing(APPROVED, IN_PLAN, ONLINE, answering)
    const [tag] = buttons(section(html) ?? '')
    expect(attr(tag!, 'aria-current')).toBe('true')
    expect(buttons(html).filter(button => attr(button, 'aria-current') !== undefined)).toEqual([tag])
    expect(section(html)).toMatch(/<span class="bot-preview live" id="[^"]*">Research is thinking<\/span>/)
  })

  const facesIn = (row: string) => Array.from(row.matchAll(/<span class="avatar tone-(\w+)"[^>]*>(\w)<|<span class="stack-more">([^<]*)</g), ([, tone, letter, more]) => (more ?? `${letter} ${tone}`))

  it("draws a member's avatar as the roster draws that bot, and a seat the roster no longer lists by its own name", () => {
    const [row] = rowsIn(showing(APPROVED, AT_LAUNCH, ONLINE, groups(['trio', 'Trio', seat('default'), seat('research'), seat('gone', 'zed')])))
    expect(facesIn(row!)).toEqual(['E ink', 'R umber', 'Z slate'])
    expect(row).toMatch(/<span class="stack" aria-hidden="true">/)
    expect(textOf(row!)).toEqual(['Trio', 'Emu, Research and zed'])
  })

  it('keeps the stack to three places, the third saying how many more, and names every member under the name', () => {
    const [row] = rowsIn(showing(APPROVED, AT_LAUNCH, ONLINE, groups(['big', 'Everyone', seat('default'), seat('research'), seat('gone', 'zed'), seat('timothy'), seat('highwing')])))
    expect(facesIn(row!)).toEqual(['E ink', 'R umber', '+3'])
    expect(textOf(row!)).toEqual(['Everyone', 'Emu, Research, zed, Timothy · CEO and highwing'])
  })

  it.each([
    ['Hermes has made none', NO_GROUPS], ['this Hermes has no group chats', { state: 'unsupported' }], ['Hermes has not said yet', { state: 'loading' }], ['nothing has been pushed yet', undefined]
  ] as [string, Groups | undefined][])('draws no Group chats section when %s', (_, held) => {
    expect(section(showing(APPROVED, AT_LAUNCH, ONLINE, held))).toBeNull()
  })

  it('has a Compact sidebar toggle that says whether the sidebar is compact, and Ctrl+B as its keys', () => {
    for (const compact of [false, true]) {
      const toggle = named(showing(APPROVED, AT_LAUNCH, ONLINE, NO_GROUPS, {}, new Map(), compact), 'Compact sidebar')!
      expect(attr(toggle, 'aria-pressed')).toBe(String(compact))
      expect(attr(toggle, 'aria-keyshortcuts')).toBe('Control+B')
      expect(attr(toggle, 'title')).toBe('Compact sidebar (Ctrl+B)')
    }
  })

  it("names each face by its bot or group in a tooltip when compact, and draws no tooltip over a row that shows its name", () => {
    const plan = groups(['plan', 'Launch plan', seat('default', 'emu'), seat('research')])
    const tips = (compact: boolean) => buttons(showing(APPROVED, AT_LAUNCH, ONLINE, plan, {}, new Map(), compact))
      .filter(tag => /class="bot(-feature)?"/.test(tag)).map(tag => attr(tag, 'title'))
    expect(tips(true)).toEqual(['Emu', 'Launch plan', 'dr eggbot', 'Research', 'Timothy · CEO', 'Hermes', 'highwing'])
    expect(tips(false).every(tip => tip === undefined)).toBe(true)
  })

  it('has a paint for every tone a bot can carry', () => {
    const css = readFileSync('apps/desktop/src/renderer/styles/app.css', 'utf8')
    for (const tone of ['ink', ...BOT_TONES]) expect(css, tone).toMatch(new RegExp(`\\.tone-${tone} \\{ background: var\\(--`))
  })
})

describe('deleting a bot from its menu', () => {
  const bots = listed(fact('editor', 'Editor'))
  const editor = bots.state === 'listed' ? botsIn(bots.roster).find(bot => bot.id === 'editor') : undefined
  if (editor === undefined) throw new Error('expected Editor in the roster')
  const HOW = 'This Hermes can&#x27;t delete bots from Highwing. To delete Editor, run hermes profile delete editor on the Hermes machine.'
  const menu = (deletes: boolean) => renderToStaticMarkup(
    <RowMenu name="Editor" items={botMenuOf(editor, 'section', false, deletes, NO_STATUS)} more={{ to: 'more', bot: editor.id }} anchor={() => ({ at: 'point', x: 0, y: 0 })} onChoose={() => {}} onBlocked={() => {}} onClose={() => {}} />
  )
  const dialog = (state: BotDelete | null) => {
    if (state === null) throw new Error('expected the dialog to stay open')
    return renderToStaticMarkup(<BotDeleteDialog state={state} onCancel={() => {}} onConfirm={() => {}} />)
  }
  const buttonsIn = (markup: string) => Array.from(markup.matchAll(/<button([^>]*)>([^<]*)<\/button>/g), ([, tag, label]) => `${label}${/ disabled=""/.test(tag ?? '') ? ' (disabled)' : ''}`)

  it("draws Delete… as unavailable on a Hermes that can't delete bots, with how to delete the bot as its title and its description", () => {
    const markup = menu(false)
    const del = /<button[^>]*title="([^"]*)"[^>]*aria-disabled="true"[^>]*aria-describedby="([^"]*)"[^>]*>.*?Delete…/.exec(markup)
    expect(del?.[1]).toBe(HOW)
    expect(markup).toContain(`id="${del?.[2]}" aria-hidden="true">${HOW}</span>`)
  })

  it('draws Delete… as any other item on a Hermes that deletes bots', () => {
    expect(menu(true)).not.toContain('aria-disabled="true"')
  })

  it('asks first, saying what goes with the bot, with Cancel and Delete', () => {
    const asking = dialog({ bot: editor, phase: 'asking' })
    expect(asking).toContain('>Delete Editor?</h2>')
    expect(asking).toContain("<p>Hermes stops Editor and deletes it, with its chats, memory, skills, routines and settings. It can&#x27;t bring them back.</p>")
    expect(buttonsIn(asking)).toEqual(['Cancel', 'Delete'])
    expect(asking).not.toContain('role="alert"')
  })

  it('reads Deleting… with neither button usable while Hermes deletes the bot', () => {
    const deleting = dialog({ bot: editor, phase: 'deleting' })
    expect(buttonsIn(deleting)).toEqual(['Cancel (disabled)', 'Deleting… (disabled)'])
    expect(deleting).toContain('aria-busy="true"')
  })

  it('says the bot is deleted and shows the command Hermes names, with only Close, when the settlement is pending', () => {
    const pending = dialog(afterDelete(editor, { ok: true, value: { bot: editor.id, retry: 'hermes profile purge-identity editor' } }))
    expect(pending).toContain('>Editor is deleted</h2>')
    expect(pending).toContain('<p role="status">To finish, run <code>hermes profile purge-identity editor</code> on the Hermes machine.</p>')
    expect(buttonsIn(pending)).toEqual(['Close'])
  })

  it("says why Hermes didn't delete the bot under the words, as an alert, and lets Delete be tried again", () => {
    const refused = dialog(afterDelete(editor, { ok: false, refusal: { kind: 'offline', message: "Highwing couldn't reach Hermes, so it can't tell whether editor was deleted." } }))
    expect(refused).toContain('<p class="refused" role="alert">Highwing couldn&#x27;t reach Hermes, so it can&#x27;t tell whether editor was deleted.</p>')
    expect(buttonsIn(refused)).toEqual(['Cancel', 'Delete'])
  })

  it("shows today's hint for the Hermes machine when Hermes turns out not to delete bots", () => {
    expect(dialog(afterDelete(editor, { ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't delete bots from Highwing." } }))).toContain(`role="alert">${HOW}</p>`)
  })
})

describe('bot activity in the sidebar', () => {
  const busy = (activity: BotStatuses) => showing(APPROVED, AT_LAUNCH, ONLINE, NO_GROUPS, activity)
  const showingFace = (face: BotActivity, muted = false): BotStatus => ({ busy: face === 'unread' ? null : face, unread: face === 'unread', muted })
  const rowOf = (html: string, bot: string) => new RegExp(`<div class="bot-row[^"]*"[^>]*>(?:(?!<div class="bot-row).)*data-bot="${bot}"(?:(?!<div class="bot-row).)*`, 's').exec(html)?.[0] ?? ''
  const markOf = (row: string) => /<span class="bot-activity" data-activity="(\w+)" aria-hidden="true">(.*?)<\/span>(?=<span class="bot-badge"|<\/span>)/s.exec(row)
  const described = (html: string, label: string) =>
    (attr(named(html, label)!, 'aria-describedby') ?? '').split(' ').map(id => new RegExp(`id="${id}">([^<]*)<`).exec(html)?.[1])

  it.each([
    ['working', 'Working', 3], ['waiting', 'Waiting for you', 0], ['unread', 'New reply', 0]
  ] as const)('draws a %s mark on a row, hidden from a screen reader, which hears %j before the preview', (state, words, dots) => {
    const html = busy({ timothy: showingFace(state) } as BotStatuses)
    const row = rowOf(html, 'timothy')
    expect(row).toContain(`data-activity="${state}"`)
    expect(markOf(row)?.[1]).toBe(state)
    expect((markOf(row)?.[2] ?? '').match(/<span>/g) ?? [], 'three dots for working').toHaveLength(dots)
    expect(described(html, 'Timothy · CEO')).toEqual([words, 'Should I start building Launch'])
    expect(named(html, 'Timothy · CEO'), 'the name stays as other steps find it').toBeDefined()
  })

  it('draws the mark on the default bot\'s card beside its star, described by the words alone', () => {
    const html = busy({ default: showingFace('waiting') } as BotStatuses)
    const card = rowOf(html, 'default')
    expect(card).toMatch(/class="bot-row bot-row-feature"[^>]*data-activity="waiting"/)
    expect(card).toMatch(/<span class="bot-activity" data-activity="waiting" aria-hidden="true">.*<\/span><span class="bot-badge"/s)
    expect(described(html, 'Emu, default bot')).toEqual(['Waiting for you'])
  })

  it('draws nothing on a bot with nothing to show, and only on the bots that have something', () => {
    const html = busy({ research: showingFace('unread') } as BotStatuses)
    expect(html.match(/class="bot-activity"/g)).toHaveLength(1)
    expect(rowOf(html, 'timothy')).not.toContain('data-activity')
    expect(described(html, 'Timothy · CEO')).toEqual(['Should I start building Launch'])
    expect(attr(named(html, 'Emu, default bot')!, 'aria-describedby')).toBeUndefined()
    expect(showing(APPROVED, AT_LAUNCH, ONLINE, NO_GROUPS, undefined)).not.toContain('bot-activity')
  })

  it('draws a muted mark beside a waiting mark and an unread mark, and a screen reader hears that the bot is muted', () => {
    const html = busy({ timothy: showingFace('waiting', true), research: showingFace('unread', true), default: showingFace('unread', true) } as BotStatuses)
    for (const bot of ['timothy', 'research', 'default']) {
      expect(rowOf(html, bot), bot).toMatch(/data-muted="true"/)
      expect(rowOf(html, bot), bot).toMatch(/<span class="bot-activity"[^>]*>.*<\/span><span class="bot-muted" aria-hidden="true"><svg/s)
    }
    expect(described(html, 'Timothy · CEO')).toEqual(['Waiting for you, muted', 'Should I start building Launch'])
    expect(described(html, 'Emu, default bot')).toEqual(['New reply, muted'])
  })

  it('draws a muted mark alone on a muted bot with nothing else to show, and none on a bot that is not muted', () => {
    const html = busy({ timothy: { busy: null, unread: false, muted: true } } as BotStatuses)
    expect(rowOf(html, 'timothy')).not.toContain('data-activity')
    expect(html.match(/class="bot-muted"/g)).toHaveLength(1)
    expect(described(html, 'Timothy · CEO')).toEqual(['Muted', 'Should I start building Launch'])
    expect(rowOf(html, 'research')).not.toContain('data-muted')
  })
})

describe('pinned and hidden bots in the sidebar', () => {
  const MARKED = listed(
    fact('default', 'Hermes', { isDefault: true }),
    fact('editor', 'Editor', { section: 'Writing' }),
    fact('researcher', 'Researcher', { section: 'Research', pinned: true }),
    fact('old', 'Old Helper', { hidden: true }),
    fact('test', 'Test Bot', { hidden: true })
  )
  const toggleOf = (html: string) => buttons(html).find(tag => tag.includes('data-hidden-toggle'))
  const rowsOf = (html: string) => buttons(html).filter(tag => /class="bot(-feature)?"/.test(tag)).map(tag => attr(tag, 'aria-label'))
  const headingsOf = (html: string) => Array.from(html.matchAll(/<h3>(?:<button[^>]*>)?(?:<svg.*?<\/svg>)?([^<]*)/g), ([, words]) => words)

  it('draws Pinned under the card, then the sections, then a collapsed Hidden (N) with no hidden rows', () => {
    const html = render(MARKED)
    expect(headingsOf(html)).toEqual(['Pinned', 'Writing', 'Hidden (2)'])
    expect(rowsOf(html)).toEqual(['Hermes, default bot', 'Researcher', 'Editor'])
    expect(attr(toggleOf(html)!, 'aria-expanded')).toBe('false')
  })

  it('draws no card for a hidden default bot', () => {
    const html = showing(listed(fact('default', 'Hermes', { isDefault: true, hidden: true }), fact('editor', 'Editor')), undefined)
    expect(rowsOf(html)).toEqual(['Editor'])
    expect(headingsOf(html)).toEqual(['Unassigned', 'Hidden (1)'])
  })

  it('opens Hidden at once, at lower emphasis, when every bot is hidden', () => {
    const html = render(listed(fact('old', 'Old Helper', { hidden: true }), fact('test', 'Test Bot', { hidden: true })))
    expect(attr(toggleOf(html)!, 'aria-expanded')).toBe('true')
    expect(rowsOf(html)).toEqual(['Old Helper', 'Test Bot'])
    expect(html.match(/<div class="bot-row" data-place="hidden">/g)).toHaveLength(2)
  })

  it('opens Hidden at once when the open chat is a hidden bot', () => {
    const html = showing(MARKED, { shown: { kind: 'bot', bot: 'old' as BotId, sessionId: null }, opening: null, missing: null })
    expect(attr(toggleOf(html)!, 'aria-expanded')).toBe('true')
    expect(marked(html, 'aria-current')).toEqual(['Old Helper'])
  })
})
