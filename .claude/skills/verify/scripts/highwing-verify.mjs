#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, appendFileSync, openSync, readSync, closeSync } from 'node:fs'
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const DESKTOP = join(REPO, 'apps/desktop')
const MAIN_JS = join(DESKTOP, 'out/main/index.js')
const BROWSER_JS = join(dirname(fileURLToPath(import.meta.url)), 'sign-in-browser.mjs')
const EVIDENCE_ROOT = '/tmp/highwing-verify'
const SCRATCH_ROOT = '/tmp/highwing-verify-scratch'
const PACKAGED_ROOT = join(REPO, 'node_modules/.cache/highwing-verify')
const REFERENCE = join(REPO, 'docs/design/reference')
const SIZE = { width: 1180, height: 860 }
const QUIT_MS = 5_000
/** The main process aborts within milliseconds once its GPU process can't be started again. */
const LAUNCHER_SETTLE_MS = 2_000
const LOGOUT_MS = 20_000
const VIDEO_HOLD_MS = 700
const requireDesktop = createRequire(join(DESKTOP, 'package.json'))

const FAKE_HOST = 'hermes-host.example-tailnet.ts.net'
/** The fake machine's address on the local network, which answers a timing sooner than its tailnet name. */
const FAKE_LAN_HOST = '192.168.1.20'
/** The dev server a fixture names. `--serve` puts its own origin in its place. */
const DEV_ORIGIN = 'http://localhost:5173'
const ERRAND = join(REPO, 'fixtures/errand.jsonl')
const SETTINGS_FILE = 'connection.json'
const SIGN_INS_FILE = 'sign-ins.json'
const KEYRINGS = ['test', 'system']
const USER_FILES = ['HIGHWING_VERIFY_USER_FILE', 'HIGHWING_VERIFY_PASSWORD_FILE']
const MODE_FILE = 'mode.json'
const MODES = ['bots', 'chats']
const THEME_FILE = 'theme.json'
const LINK_PREVIEWS_FILE = 'link-previews.json'
const UPDATE_CHECK_FILE = 'update-check.json'
const SNOOZES_FILE = 'snoozes.json'
const THEMES = ['system', 'light', 'dark']
/** What GNOME's portal backend reads for each desktop theme a run can set. */
const COLOR_SCHEMES = { light: 'default', dark: 'prefer-dark' }
const BUS_QUIT_MS = 3_000

const HOME = { id: 'home', name: 'hermes-host', pick: 'fastest', ways: [{ kind: 'remote', host: FAKE_HOST }, { kind: 'ssh', host: FAKE_LAN_HOST }] }
const LAPTOP = { id: 'laptop', name: 'This computer', pick: 'fastest', ways: [{ kind: 'local' }] }
/** An address the fake ssh cannot resolve, first in priority, so every dial has to fall back to the tailnet name. */
const DEAD_FIRST = { id: 'home', name: 'hermes-host', pick: 'order', ways: [{ kind: 'ssh', host: '192.168.1.99' }, { kind: 'remote', host: FAKE_HOST }] }
const savedServers = servers => JSON.stringify({ version: 2, current: servers[0].id, servers })
// The ssh destination rule of packages/hermes/src/domain/reach.ts, so a run saves only what the app would.
const parseSshHost = raw => (/^(?:[A-Za-z0-9_][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(raw) && raw.length <= 253 ? raw : null)

const SAVED = {
  none: () => null,
  local: () => JSON.stringify({ version: 1, target: { kind: 'local' } }),
  remote: () => JSON.stringify({ version: 1, target: { kind: 'remote', host: FAKE_HOST } }),
  url: url => JSON.stringify({ version: 1, target: { kind: 'url', url } }),
  ways: () => savedServers([HOME]),
  servers: () => savedServers([HOME, LAPTOP]),
  fallback: () => savedServers([DEAD_FIRST]),
  unreadable: () => '{"version": 1, "target"',
  newer: () => JSON.stringify({ version: 3, servers: [{ kind: 'relay' }] })
}
const SAVED_WITH = { host: ['none', 'local', 'remote', 'ways', 'servers', 'fallback', 'unreadable', 'newer'], webapp: ['none', 'url', 'unreadable', 'newer'] }
const STAND_IN_HOST = 'hermes.example.com'

const STATES = {
  window: page => page.locator('#root > :not([hidden])').first(),
  setup: page => page.getByRole('button', { name: 'Connect', exact: true, disabled: false }),
  'setup-checking': page => page.getByRole('status', { name: 'Checking' }),
  'setup-failed': page => page.getByRole('alert'),
  'setup-saved': page => page.getByRole('button', { name: 'Open chat', exact: true }),
  'via-lan': page => page.locator('.ways [aria-current="true"]', { hasText: FAKE_LAN_HOST }),
  'via-tailnet': page => page.locator('.ways [aria-current="true"]', { hasText: FAKE_HOST }),
  intro: page => page.getByRole('region', { name: 'Intro', exact: true }),
  settings: page => page.getByRole('heading', { name: 'Settings', exact: true, level: 1 }),
  toast: page => page.getByRole('status').locator('.toast-open').first(),
  live: page => page.getByRole('button', { name: 'Send', exact: true, disabled: false }),
  'tool-running': page => page.locator('.step[data-end="live"]').filter({ hasText: /^Running / }),
  approval: page => page.getByRole('group', { name: 'Run this command?' }).getByRole('button', { name: 'Run once', exact: true, disabled: false }),
  settled: page => page.locator('[data-end="done"]'),
  drawn: page => page.locator('.prose:has(.diagram):not(:has(.diagram[data-state="drawing"]))').last(),
  offline: page => page.getByRole('status', { name: 'Connection' }),
  regenerate: page => page.getByRole('button', { name: 'Regenerate', exact: true, disabled: false }),
  'slash-menu': page => page.getByRole('listbox', { name: 'Commands and skills' }),
  mentions: page => page.getByRole('listbox', { name: 'Mentions' }),
  'relay-waiting': page => page.locator('.turn.relay [role="status"]'),
  bots: page => page.locator('aside[data-state="listed"], .bot-pick[data-state="listed"]'),
  apps: page => page.getByRole('region', { name: 'Connectors', exact: true }),
  unstarted: page => page.locator('main#scroll:empty'),
  'helper-running': page => page.locator('.helper[data-end="live"]').filter({ has: page.locator('> .head > .sr', { hasText: /^working$/ }) }),
  preview: page => page.getByRole('region', { name: 'Preview', exact: true }),
  'group-thinking': page => page.locator('#transcript .tip.thinking').filter({ hasText: / (?:is|are) thinking$/ }),
  'group-replied': page => page.locator('#transcript:has(.said-by):not(:has(.tip))'),
  pet: page => page.locator('#transcript .tip.pet .face[data-mood="working"]'),
  'pet-picture': page => page.locator('#transcript .tip.pet img.pet-picture')
}

const rendered = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

const nth = (ctx, role, name, n) => ctx.page.getByRole(role, { name, exact: true }).nth(Number(n) - 1)

/** Runs in the page, so it carries its own helpers. */
function sampleCode({ lang, ms }) {
  const sample = () => {
    const blocks = Array.from(document.querySelectorAll('#scroll .code')).filter(block => lang === null || block.querySelector('.lang')?.textContent === lang)
    const block = blocks.at(-1)
    if (block === undefined) return null
    const colors = new Set()
    const walker = document.createTreeWalker(block.querySelector('pre code'), NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) if (node.data.trim() !== '') colors.add(getComputedStyle(node.parentElement).color)
    return { block, seen: { colors: [...colors], open: block.hasAttribute('data-open'), height: block.getBoundingClientRect().height, scroll: document.querySelector('#scroll').scrollHeight } }
  }
  if (ms === undefined) return sample()?.seen ?? null
  return new Promise(resolve => {
    let samples = []
    let watched = null
    const finish = () => {
      observer.disconnect()
      clearTimeout(timer)
      resolve(samples)
    }
    const take = () => {
      const now = sample()
      if (now === null) return
      if (now.block !== watched) [watched, samples] = [now.block, []]
      samples.push(now.seen)
      if (now.seen.colors.length > 1) finish()
    }
    const observer = new MutationObserver(take)
    const timer = setTimeout(finish, ms)
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
    take()
  })
}

const ACTIVITIES = ['working', 'waiting', 'unread', 'none']
const WORKING_MARK_SIZES = { picture: 44, face: 22 }

const STEPS = {
  wait: { arity: 1, run: async (ctx, state) => waitFor(ctx, state) },
  see: { arity: 1, run: async (ctx, text) => ctx.page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout: ctx.timeout }) },
  said: { arity: 1, run: async (ctx, text) => ctx.page.locator('#scroll').getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout: ctx.timeout }) },
  click: { arity: 2, run: async (ctx, role, name) => (await actable(ctx.page, role, name)).click({ timeout: ctx.timeout }) },
  dblclick: { arity: 2, run: async (ctx, role, name) => (await actable(ctx.page, role, name)).dblclick({ timeout: ctx.timeout }) },
  'click-at': { arity: 3, run: async (ctx, role, name, n) => nth(ctx, role, name, n).click({ timeout: ctx.timeout }) },
  'right-click': { arity: 2, run: async (ctx, role, name) => byRole(ctx.page, role, name).click({ button: 'right', timeout: ctx.timeout }) },
  'select-words': { arity: 1, run: async (ctx, text) => ctx.page.locator('#scroll').getByText(text, { exact: false }).first().click({ clickCount: 3, timeout: ctx.timeout }) },
  wheel: {
    arity: 3,
    run: async (ctx, role, name, dy) => {
      await (await actable(ctx.page, role, name)).hover({ timeout: ctx.timeout })
      await ctx.page.mouse.wheel(0, Number(dy))
    }
  },
  drag: {
    arity: 4,
    run: async (ctx, role, name, dx, dy) => {
      const box = await (await actable(ctx.page, role, name)).boundingBox({ timeout: ctx.timeout })
      if (box === null) throw new Error(`${role} "${name}" has no box to drag`)
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
      await ctx.page.mouse.move(x, y)
      await ctx.page.mouse.down()
      await ctx.page.mouse.move(x + Number(dx), y + Number(dy), { steps: 8 })
      await ctx.page.mouse.up()
    }
  },
  'hover-shot': {
    arity: 2,
    run: async (ctx, text, name) => {
      await ctx.page.locator('#scroll').getByText(text, { exact: false }).first().hover({ timeout: ctx.timeout })
      await shoot(ctx, name, { pointer: 'kept' })
    }
  },
  hover: { arity: 2, run: async (ctx, role, name) => byRole(ctx.page, role, name).hover({ timeout: ctx.timeout }) },
  'point-above': {
    arity: 3,
    run: async (ctx, role, name, dy) => {
      const control = byRole(ctx.page, role, name)
      await control.hover({ timeout: ctx.timeout })
      const box = await control.boundingBox()
      if (box === null) throw new Error(`${role} "${name}" has no box to point above`)
      await ctx.page.mouse.move(box.x + box.width / 2, box.y - Number(dy))
    }
  },
  'pointer-shot': { arity: 1, run: async (ctx, name) => shoot(ctx, name, { pointer: 'kept' }) },
  'press-pointer': { arity: 0, run: async ctx => { await ctx.page.mouse.down(); await ctx.page.mouse.up() } },
  'right-click-words': { arity: 1, run: async (ctx, text) => ctx.page.locator('#scroll').getByText(text, { exact: false }).first().click({ button: 'right', timeout: ctx.timeout }) },
  type: {
    arity: 2,
    logs: true,
    run: async (ctx, label, text) => {
      const field = await secretField(ctx, 'type', label, text)
      await field.fill(expand(ctx, text), { timeout: ctx.timeout })
    }
  },
  select: { arity: 2, run: async (ctx, label, option) => void (await ctx.page.getByLabel(label, { exact: true }).selectOption({ label: option }, { timeout: ctx.timeout })) },
  chosen: {
    arity: 2,
    run: async (ctx, label, option) => {
      const field = ctx.page.getByLabel(label, { exact: true })
      const held = await poll(ctx, () => field.evaluate(select => select.selectedOptions[0]?.textContent ?? null, null, { timeout: ctx.timeout }), found => found === option)
      if (held !== option) throw new Error(`"${label}" shows ${JSON.stringify(held)}, not ${JSON.stringify(option)}`)
    }
  },
  press: { arity: 1, run: async (ctx, key) => ctx.page.keyboard.press(key) },
  reload: { arity: 0, run: async ctx => void await ctx.page.reload() },
  pause: {
    arity: 1,
    run: async (ctx, ms) => {
      if (!/^\d+$/.test(ms)) throw new Error(`pause takes a whole number of ms, not "${ms}"`)
      await ctx.page.waitForTimeout(Number(ms))
    }
  },
  gone: { arity: 2, run: async (ctx, role, name) => waitGone(ctx, role, name) },
  inview: { arity: 2, run: async (ctx, role, name) => checkInView(ctx, role, name) },
  'page-fits': { arity: 0, run: async ctx => checkPageFits(ctx) },
  inside: { arity: 4, run: async (ctx, role, name, outerRole, outerName) => checkInside(ctx, role, name, outerRole, outerName) },
  'same-row': { arity: 4, run: async (ctx, role, name, otherRole, otherName) => checkSameRow(ctx, role, name, otherRole, otherName) },
  'one-line': { arity: 1, run: async (ctx, text) => checkOneLine(ctx, text) },
  place: {
    arity: 1,
    run: async (ctx, text) => {
      const top = await threadTopOf(ctx, text)
      ctx.places.set(text, top)
      log(ctx, `  "${text}" sits ${top.toFixed(1)}px below the thread's top edge`)
    }
  },
  kept: {
    arity: 1,
    run: async (ctx, text) => {
      if (!ctx.places.has(text)) throw new Error(`kept "${text}" needs a place "${text}" before it`)
      const [before, after] = [ctx.places.get(text), await threadTopOf(ctx, text)]
      log(ctx, `  "${text}" sat ${before.toFixed(1)}px below the thread's top edge and sits ${after.toFixed(1)}px now, moved ${(after - before).toFixed(1)}px`)
      if (Math.abs(after - before) > 1) throw new Error(`"${text}" moved ${(after - before).toFixed(1)}px on screen`)
    }
  },
  flush: { arity: 2, run: async (ctx, css, otherCss) => checkFlush(ctx, css, otherCss) },
  ring: { arity: 2, run: async (ctx, role, name) => checkRing(ctx, role, name) },
  reveal: { arity: 2, run: async (ctx, role, name) => byRole(ctx.page, role, name).scrollIntoViewIfNeeded({ timeout: ctx.timeout }) },
  shot: { arity: 1, run: async (ctx, name, state) => state === undefined ? shoot(ctx, name) : shootHeld(ctx, state, name) },
  field: {
    arity: 3,
    run: async (ctx, label, lines, outcome) => {
      if (outcome !== 'fits' && outcome !== 'scrolls') throw new Error(`field outcome must be "fits" or "scrolls", not "${outcome}"`)
      const m = await ctx.page.getByLabel(label, { exact: true }).evaluate(el => {
        const style = getComputedStyle(el)
        return {
          client: el.clientHeight,
          content: el.scrollHeight,
          lineHeight: parseFloat(style.lineHeight),
          padding: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
          scrollbar: el.offsetWidth - el.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)
        }
      }, undefined, { timeout: ctx.timeout })
      const shown = Math.round((m.client - m.padding) / m.lineHeight)
      const scrolls = m.content > m.client + 1 && m.scrollbar > 2
      log(ctx, `  "${label}" shows ${shown} lines in ${m.client}px (content ${m.content}px, scrollbar ${m.scrollbar}px), ${scrolls ? 'scrolls' : 'fits'}`)
      if (shown !== Number(lines)) throw new Error(`"${label}" shows ${shown} lines, not ${lines}`)
      if (scrolls !== (outcome === 'scrolls')) throw new Error(`"${label}" ${scrolls ? 'scrolls' : 'fits'}, not ${outcome}`)
    }
  },
  pinned: {
    arity: 0,
    run: async ctx => {
      const m = await ctx.page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const scroller = document.querySelector('#scroll')
        const footer = document.querySelector('footer')
        if (!scroller || !footer) return null
        const rows = scroller.querySelectorAll('.request, .thread > *, .turn.pending > *, .relay-reply > *')
        const view = scroller.getBoundingClientRect()
        const viewBottom = view.bottom - (parseFloat(getComputedStyle(scroller).scrollPaddingBlockEnd) || 0)
        const row = rows.length > 0 ? rows[rows.length - 1].getBoundingClientRect() : { top: view.top, bottom: viewBottom }
        return {
          fromEnd: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
          rowTop: row.top,
          rowBottom: row.bottom,
          viewTop: view.top,
          viewBottom,
          footerTop: footer.getBoundingClientRect().top
        }
      })
      if (m === null) throw new Error('no #scroll or footer on the page')
      log(ctx, `  thread ${m.fromEnd.toFixed(1)}px from its end, last row ${m.rowTop.toFixed(1)}-${m.rowBottom.toFixed(1)} in view ${m.viewTop.toFixed(1)}-${m.viewBottom.toFixed(1)}, footer top ${m.footerTop.toFixed(1)}`)
      if (m.fromEnd > 1) throw new Error(`thread is ${m.fromEnd.toFixed(1)}px short of its end`)
      const fitsInView = m.rowBottom - m.rowTop <= m.viewBottom - m.viewTop
      if (m.rowBottom > m.viewBottom + 0.5 || m.rowBottom < m.viewTop || (fitsInView && m.rowTop < m.viewTop - 0.5)) throw new Error('the last row of the thread is not in view')
      if (m.viewBottom > m.footerTop + 0.5) throw new Error('the composer covers the thread')
    }
  },
  'disabled-at': {
    arity: 3,
    run: async (ctx, role, name, n) => {
      if (!(await nth(ctx, role, name, n).isDisabled({ timeout: ctx.timeout }))) throw new Error(`${role} "${name}" number ${n} is enabled`)
    }
  },
  disabled: {
    arity: 2,
    run: async (ctx, role, name) => {
      if (!(await byRole(ctx.page, role, name).isDisabled({ timeout: ctx.timeout }))) throw new Error(`${role} "${name}" is enabled`)
    }
  },
  opened: {
    arity: 2,
    run: async (ctx, action, target) => {
      const call = action === 'browse' ? { action, url: served(ctx, target) } : { action, path: target }
      const calls = await pollUntil(ctx, () => opensRecorded(ctx), recorded => recorded.length > 0).catch(() => [])
      if (calls.length !== 1 || JSON.stringify(calls[0]) !== JSON.stringify(call)) {
        throw new Error(`expected exactly one open call ${JSON.stringify(call)}, recorded ${JSON.stringify(calls)}`)
      }
    }
  },
  'nothing-opened': {
    arity: 0,
    run: async ctx => {
      const calls = opensRecorded(ctx)
      if (calls.length > 0) throw new Error(`main opened ${calls.length} thing(s) on the desktop: ${JSON.stringify(calls)}`)
    }
  },
  previewing: {
    arity: 1,
    run: async (ctx, url) => {
      const wanted = isPattern(url) ? nameMatcher(url) : served(ctx, url)
      const matches = state => state !== null && !state.loading && (typeof wanted === 'string' ? state.url === wanted : wanted.test(state.url))
      const state = await poll(ctx, () => inPreview(ctx, 'state'), matches)
      if (!matches(state)) throw new Error(`the preview is ${state === null ? 'not open' : `on ${state.url}${state.loading ? ', still loading' : ''}`}, not on ${url}`)
      log(ctx, `  the preview shows ${state.url} at ${JSON.stringify(state.bounds)}, ${state.visible ? 'visible' : 'hidden'}`)
    }
  },
  saved: {
    arity: 2,
    run: async (ctx, name, text) => {
      const read = async () => { try { return readFileSync(join(ctx.evidence, 'saves', name), 'utf8') } catch { return null } }
      const held = await poll(ctx, read, content => content?.includes(text) === true)
      if (held?.includes(text) !== true) throw new Error(`saves/${name} ${held === null ? 'was never written' : `does not hold ${JSON.stringify(text)}: ${JSON.stringify(held.slice(0, 200))}`}`)
      log(ctx, `  saves/${name} holds ${JSON.stringify(held.slice(0, 200))}`)
    }
  },
  'saved-image': {
    arity: 2,
    run: async (ctx, name, size) => {
      const path = join(ctx.evidence, 'saves', name)
      const read = () => ctx.app.evaluate(({ nativeImage }, at) => { const { width, height } = nativeImage.createFromPath(at).getSize(); return `${width}x${height}` }, path)
      const held = await poll(ctx, read, found => found === size)
      if (held !== size) throw new Error(`saves/${name} ${existsSync(path) ? `decodes as ${held}, not ${size}` : 'was never written'}`)
      log(ctx, `  saves/${name} is a ${held} image of ${statSync(path).size} bytes`)
    }
  },
  'tool-image': {
    arity: 2,
    run: async (ctx, path, want) => {
      if (want !== 'drawn' && want !== 'refused') throw new Error(`tool-image takes drawn or refused, not ${JSON.stringify(want)}`)
      const sessionId = JSON.parse(readFileSync(ctx.fixture ?? fail('tool-image needs --fixture'), 'utf8').split('\n')[0]).sessionId
      const got = await ctx.page.evaluate(async request => {
        const outcome = await window.highwing.image(request)
        return outcome.ok ? `drawn as ${outcome.type}, ${outcome.bytes.byteLength} bytes` : 'refused'
      }, { kind: 'tool', sessionId, path })
      log(ctx, `  main answered ${got}`)
      if ((got === 'refused') !== (want === 'refused')) throw new Error(`main answered ${got} for ${path}, not ${want}`)
    }
  },
  'nothing-saved': {
    arity: 0,
    run: async ctx => {
      const held = existsSync(join(ctx.evidence, 'saves')) ? readdirSync(join(ctx.evidence, 'saves')) : []
      if (held.length > 0) throw new Error(`main saved ${held.join(', ')}`)
    }
  },
  'page-says': {
    arity: 1,
    run: async (ctx, text) => {
      const said = await poll(ctx, () => inPreview(ctx, 'text'), held => held?.includes(text) === true)
      if (said?.includes(text) !== true) throw new Error(`the previewed page does not say ${JSON.stringify(text)}: ${JSON.stringify(said?.slice(0, 200) ?? 'no page')}`)
    }
  },
  'frame-says': {
    arity: 2,
    run: async (ctx, title, text) => {
      const read = () => inFrame(ctx, title, () => document.body ? document.body.innerText : '').catch(() => null)
      const said = await poll(ctx, read, held => held?.includes(text) === true)
      if (said?.includes(text) !== true) throw new Error(`the frame "${title}" does not say ${JSON.stringify(text)}: ${JSON.stringify(said?.slice(0, 200) ?? 'no frame')}`)
    }
  },
  'frame-end': {
    arity: 2,
    run: async (ctx, title, wanted) => {
      if (wanted !== 'yes' && wanted !== 'no') throw new Error(`frame-end takes yes or no, not "${wanted}"`)
      const read = () => inFrame(ctx, title, () => {
        const page = document.scrollingElement ?? document.documentElement
        return { top: page.scrollTop, view: page.clientHeight, height: page.scrollHeight }
      }).catch(() => null)
      const atEnd = m => m !== null && m.top + m.view >= m.height - 2
      const m = await poll(ctx, read, held => held !== null && atEnd(held) === (wanted === 'yes'))
      if (m === null) throw new Error(`no frame titled "${title}"`)
      log(ctx, `  frame "${title}" scrolled ${m.top}px of ${m.height - m.view}px, ${m.view}px tall`)
      if (atEnd(m) !== (wanted === 'yes')) throw new Error(`the frame "${title}" is ${atEnd(m) ? '' : 'not '}at its end`)
    }
  },
  blur: {
    arity: 0,
    run: async ctx => {
      const focused = await ctx.app.evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) window.blur()
        return BrowserWindow.getFocusedWindow() !== null
      })
      if (focused) throw new Error('a Highwing window still has focus after blur')
    }
  },
  notified: {
    arity: 2,
    run: async (ctx, title, n) => {
      const titled = () => noticesRecorded(ctx).filter(notice => notice.title === title)
      const held = await poll(ctx, async () => titled(), notices => notices.length >= Number(n))
      for (const notice of held) log(ctx, `  ${JSON.stringify(notice)}`)
      if (held.length !== Number(n)) throw new Error(`main recorded ${held.length} notification(s) titled "${title}", not ${n}`)
      ctx.notified.push({ title, n: Number(n) })
    }
  },
  'press-notice': {
    arity: 2,
    run: async (ctx, title, label) => {
      const heard = await ctx.app.evaluate(({ app }, press) => app.emit('highwing-verify:press-notice', press.title, press.label), { title, label })
      if (!heard) throw new Error('main has no listener for presses; is HIGHWING_NOTIFY_LOG set?')
      log(ctx, `  pressed "${label}" on the notification "${title}"`)
    }
  },
  cued: {
    arity: 2,
    run: async (ctx, cue, n) => {
      const held = await poll(ctx, async () => cuesRecorded(ctx, cue), cues => cues.length >= Number(n))
      log(ctx, `  main asked the window to play the ${cue} cue ${held.length} time(s)`)
      if (held.length !== Number(n)) throw new Error(`main asked for the ${cue} cue ${held.length} time(s), not ${n}`)
      ctx.cued.push({ cue, n: Number(n) })
    }
  },
  menu: { arity: 2, run: async (ctx, key, label) => pressForMenu(ctx, key, label, true) },
  'menu-without': { arity: 2, run: async (ctx, key, label) => pressForMenu(ctx, key, label, false) },
  'system-theme': {
    arity: 1,
    run: async (ctx, theme) => {
      if (!ctx.bus) throw new Error('"system-theme" needs --system-theme, because only the run\'s own desktop bus can change')
      setSystemTheme(ctx.bus, theme)
    }
  },
  palette: {
    arity: 1,
    run: async (ctx, palette) => {
      if (palette !== 'light' && palette !== 'dark') throw new Error(`"palette" takes light or dark, not "${palette}"`)
      const read = () => ctx.page.evaluate(() => {
        const token = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
        const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
        paint.fillStyle = token('--signal-soft')
        paint.fillRect(0, 0, 1, 1)
        const fill = `#${[...paint.getImageData(0, 0, 1, 1).data.slice(0, 3)].map(channel => channel.toString(16).padStart(2, '0')).join('')}`
        const diagrams = [...document.querySelectorAll('.diagram > .drawn svg')].map(svg => svg.outerHTML.toLowerCase().includes(fill))
        return { palette: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', paper: token('--paper'), graphite: token('--graphite'), body: getComputedStyle(document.body).backgroundColor, diagrams: diagrams.length, stale: diagrams.filter(fresh => !fresh).length }
      })
      const drawn = await poll(ctx, read, now => now.palette === palette && now.stale === 0)
      log(ctx, `  the page draws ${drawn.palette}: --paper ${drawn.paper}, --graphite ${drawn.graphite}, body ${drawn.body}, ${drawn.diagrams - drawn.stale} of ${drawn.diagrams} diagram(s) in its colors`)
      if (drawn.palette !== palette) throw new Error(`the page still draws ${drawn.palette} after ${ctx.timeout} ms`)
      if (drawn.stale > 0) throw new Error(`${drawn.stale} diagram(s) are still drawn in the other palette after ${ctx.timeout} ms`)
    }
  },
  'end-launcher': {
    arity: 0,
    run: async ctx => {
      const unit = ctx.launch.launcher?.unit
      if (!unit) throw new Error('"end-launcher" needs --launcher, which launches the app from a scope of its own')
      const held = scopeProcesses(unit)
      const own = unitOf(ctx.pid)
      spawnSync('systemctl', ['--user', 'stop', unit], { stdio: 'ignore' })
      log(ctx, `  stopped ${unit}, which held ${held} process(es). The app's main process is in ${own}`)
      await new Promise(done => setTimeout(done, LAUNCHER_SETTLE_MS))
      const answered = alive(ctx.pid) && await Promise.race([ctx.app.evaluate(() => true).catch(() => false), new Promise(done => setTimeout(() => done(false), ctx.timeout))])
      if (!answered) throw new Error(`the app (pid ${ctx.pid}) exited when ${unit}, the scope it was launched from, stopped`)
    }
  },
  'log-out': {
    arity: 0,
    run: async ctx => {
      if (!ctx.launch.launcher) throw new Error('"log-out" needs --launcher, which launches the app from a scope of its own')
      const main = ctx.app.process()
      const exited = new Promise(done => main.exitCode !== null || main.signalCode !== null ? done() : main.once('exit', () => done()))
      const units = [...new Set(processTree(ctx.pid).flatMap(pid => {
        try { return [unitOf(pid)] } catch { return [] }
      }))]
      // The main process comes first in the tree, so its scope's stop is queued first. A logout stops them all in one transaction.
      spawnSync('systemctl', ['--user', 'stop', '--no-block', ...units], { stdio: 'ignore' })
      const started = Date.now()
      await Promise.race([exited, new Promise(done => setTimeout(done, LOGOUT_MS))])
      log(ctx, `  stopped ${units.join(' and ')}, as a logout stops them`)
      if (main.exitCode === null && main.signalCode === null) throw new Error(`the app (pid ${ctx.pid}) did not quit within ${LOGOUT_MS} ms of its scopes stopping`)
      if (main.signalCode !== null || main.exitCode !== 0) throw new Error(`the app (pid ${ctx.pid}) ended by ${main.signalCode ?? `exit code ${main.exitCode}`} when its scopes stopped${main.signalCode === 'SIGTRAP' ? '. main.log says why' : ''}`)
      log(ctx, `  the app quit with exit code 0 after ${Date.now() - started} ms`)
    }
  },
  relaunch: {
    arity: 0,
    run: async ctx => {
      await quitApp(ctx)
      await launchApp(ctx)
      log(ctx, `  relaunched as pid ${ctx.pid}, with the user-data directory and the gateway of the first launch`)
    }
  },
  webapp: {
    arity: 1,
    run: async (ctx, command) => {
      if (!ctx.web?.tell) throw new Error('"webapp" needs --fake-webapp, because only the fake Hermes takes orders')
      if (command !== 'sign-out') throw new Error(`unknown webapp command "${command}". Known: sign-out`)
      ctx.web.tell(command)
    }
  },
  browsed: {
    arity: 1,
    run: async (ctx, n) => {
      const pages = await pollUntil(ctx, () => signInPages(ctx), opened => opened.length >= Number(n)).catch(() => signInPages(ctx))
      if (pages.length !== Number(n)) throw new Error(`main opened the gateway's sign-in page ${pages.length} time(s), not ${n}`)
      ctx.browsed = Number(n)
    }
  },
  'native-menus': {
    arity: 1,
    run: async (ctx, n) => {
      const deadline = Date.now() + MENU_SETTLE_MS
      while (Date.now() < deadline && menusRecorded(ctx).length < Number(n)) await new Promise(resolve => setTimeout(resolve, 50))
      await new Promise(resolve => setTimeout(resolve, MENU_SETTLE_MS))
      const menus = menusRecorded(ctx)
      for (const menu of menus) log(ctx, `  ${JSON.stringify(menu)}`)
      if (menus.length !== Number(n)) throw new Error(`main recorded ${menus.length} native menu(s), not ${n}`)
    }
  },
  second: {
    arity: 1,
    run: async (ctx, arg) => {
      const child = spawn(ctx.launch.executable, [...ctx.launch.args, arg], { cwd: ctx.launch.cwd, env: ctx.launch.env, stdio: 'ignore' })
      writeFileSync(ctx.launch.secondPid, String(child.pid))
      const code = await new Promise(done => {
        const timer = setTimeout(() => done(null), ctx.timeout)
        child.on('exit', (exitCode, signal) => {
          clearTimeout(timer)
          done(exitCode ?? signal)
        })
      })
      if (code === null) child.kill('SIGKILL')
      rmSync(ctx.launch.secondPid, { force: true })
      log(ctx, `  second instance pid ${child.pid} ${code === null ? `still running after ${ctx.timeout} ms, killed` : `exited with ${code}`}`)
      if (code === null) throw new Error(`the second instance did not exit within ${ctx.timeout} ms`)
    }
  },
  window: { arity: 1, run: async (ctx, which) => toWindow(ctx, which) },
  home: {
    arity: 0,
    run: async ctx => {
      const windows = await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => window.webContents.getURL()))
      if (windows.length !== 1 || windows[0] !== ctx.home) throw new Error(`the app's windows are at ${JSON.stringify(windows)}, not only at ${ctx.home}`)
    }
  },
  copied: {
    arity: 1,
    run: async (ctx, text) => {
      const held = await pollUntil(ctx, () => ctx.app.evaluate(({ clipboard }) => clipboard.readText()), value => value === text).catch(() => null)
      if (held !== text) throw new Error(`clipboard holds ${JSON.stringify(held ?? 'something else')}, not ${JSON.stringify(text)}`)
    }
  },
  'copied-image': {
    arity: 1,
    run: async (ctx, size) => {
      const read = () => ctx.app.evaluate(async ({ clipboard, nativeImage }) => {
        for (const item of await clipboard.read()) {
          const type = item.types.find(held => held.startsWith('image/'))
          if (type === undefined) continue
          const blob = await item.getType(type)
          const { width, height } = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).getSize()
          return `${width}x${height}`
        }
        return null
      })
      const held = await pollUntil(ctx, read, found => found === size).catch(() => null)
      if (held !== size) throw new Error(`the clipboard holds ${held === null ? 'no image of that size' : `an image of ${held}`}, not one of ${size}`)
      log(ctx, `  the clipboard holds a ${held} image`)
    }
  },
  value: {
    arity: 2,
    logs: true,
    run: async (ctx, label, text) => {
      const field = await secretField(ctx, 'value', label, text)
      await rendered(ctx.page)
      const held = await field.inputValue({ timeout: ctx.timeout })
      if (held === text) return
      throw new Error(ctx.secretLabels.has(label) ? `"${label}" does not hold the expected value` : `"${label}" holds ${JSON.stringify(held)}, not ${JSON.stringify(text)}`)
    }
  },
  placeholder: {
    arity: 2,
    run: async (ctx, label, text) => {
      const field = ctx.page.getByLabel(label, { exact: true })
      const shown = await pollUntil(ctx, () => field.getAttribute('placeholder', { timeout: ctx.timeout }), held => held === text).catch(() => null)
      if (shown !== text) throw new Error(`"${label}" shows the placeholder ${JSON.stringify(await field.getAttribute('placeholder'))}, not ${JSON.stringify(text)}`)
    }
  },
  focused: {
    arity: 2,
    run: async (ctx, role, name) => {
      const found = matching(ctx.page, role, name)
      if (!(await found.evaluateAll(nodes => nodes.includes(document.activeElement)))) {
        const now = await ctx.page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? 'nothing')
        throw new Error(`${role} "${name}" does not have focus; "${now}" does`)
      }
    }
  },
  count: {
    arity: 3,
    run: async (ctx, role, name, n) => {
      const found = await matching(ctx.page, role, name).count()
      if (found !== Number(n)) throw new Error(`${found} ${role}(s) named ${name}, not ${n}`)
    }
  },
  clipboard: {
    arity: 1,
    run: async (ctx, name) => {
      const read = () => ctx.app.evaluate(({ clipboard }) => clipboard.readText())
      const deadline = Date.now() + ctx.timeout
      let text = await read()
      while (text === '' || text === ctx.clipboard) {
        if (Date.now() > deadline) throw new Error(text === '' ? 'the clipboard is empty' : 'the clipboard has not changed since the last clipboard step')
        text = await read()
      }
      ctx.clipboard = text
      writeFileSync(join(ctx.evidence, `${name}.clip.txt`), text)
      log(ctx, `  saved ${name}.clip.txt (${text.length} characters)`)
    }
  },
  marks: {
    arity: 1,
    run: async (ctx, count) => {
      const found = await ctx.page.evaluate(() => ['find', 'find-current'].reduce((total, name) => total + [...(CSS.highlights.get(name) ?? [])].filter(range => !range.collapsed).length, 0))
      if (found !== Number(count)) throw new Error(`${found} ranges are marked, expected ${count}`)
    }
  },
  marked: {
    arity: 1,
    run: async (ctx, text) => {
      const held = await ctx.page.evaluate(() => [...(CSS.highlights.get('find-current') ?? [])][0]?.toString() ?? null)
      if (held !== text) throw new Error(`the current match covers ${JSON.stringify(held)}, not ${JSON.stringify(text)}`)
    }
  },
  hues: {
    arity: 1,
    run: async (ctx, n) => {
      const seen = await poll(ctx, () => ctx.page.evaluate(sampleCode, { lang: null }), held => held?.colors.length === Number(n))
      if (seen === null) throw new Error('the thread shows no code block')
      log(ctx, `  the last code block draws its text in ${seen.colors.length} color(s): ${seen.colors.join(', ')}`)
      if (seen.colors.length !== Number(n)) throw new Error(`the last code block draws its text in ${seen.colors.length} color(s), not ${n}`)
    }
  },
  fonts: {
    arity: 1,
    run: async (ctx, family) => {
      const faces = () => ctx.page.evaluate(name => [...document.fonts].filter(face => face.family.replace(/"/g, '') === name).map(face => `${face.style} ${face.weight} ${face.status}`), family)
      const settled = held => held.some(face => face.endsWith(' loaded')) && !held.some(face => face.endsWith(' loading'))
      const seen = await poll(ctx, faces, settled)
      log(ctx, `  ${family}: ${seen.join(', ') || 'no faces'}`)
      if (seen.some(face => face.endsWith(' error'))) throw new Error(`a ${family} face failed to load`)
      if (!settled(seen)) throw new Error(`no ${family} face finished loading within ${ctx.timeout} ms`)
    }
  },
  steady: {
    arity: 1,
    run: async (ctx, lang) => {
      const samples = await ctx.page.evaluate(sampleCode, { lang, ms: ctx.timeout })
      const colored = samples.at(-1)
      log(ctx, `  sampled the last "${lang}" block ${samples.length} time(s)`)
      if (colored === undefined || colored.colors.length < 2) throw new Error(`the last "${lang}" block showed no second color within ${ctx.timeout} ms`)
      if (samples.some(sample => sample.open && sample.colors.length > 1)) throw new Error(`the "${lang}" block showed colors while its fence was open`)
      const plain = samples.findLast(sample => !sample.open && sample.colors.length === 1)
      if (plain === undefined) throw new Error(`the "${lang}" block was never plain with its fence closed before its colors arrived`)
      log(ctx, `  closed and plain: block ${plain.height}px, thread ${plain.scroll}px. Colored: block ${colored.height}px, thread ${colored.scroll}px`)
      if (plain.height !== colored.height || plain.scroll !== colored.scroll) throw new Error(`the layout moved when the "${lang}" block's colors arrived`)
    }
  },
  enabled: {
    arity: 2,
    run: async (ctx, role, name) => {
      if (!(await byRole(ctx.page, role, name).isEnabled({ timeout: ctx.timeout }))) throw new Error(`${role} "${name}" is disabled`)
    }
  },
  checked: {
    arity: 2,
    run: async (ctx, role, name) => {
      if (!(await byRole(ctx.page, role, name).isChecked({ timeout: ctx.timeout }))) throw new Error(`${role} "${name}" is not checked`)
    }
  },
  unchecked: {
    arity: 2,
    run: async (ctx, role, name) => {
      if (await byRole(ctx.page, role, name).isChecked({ timeout: ctx.timeout })) throw new Error(`${role} "${name}" is checked`)
    }
  },
  current: {
    arity: 2,
    run: async (ctx, role, name) => {
      const locator = byRole(ctx.page, role, name)
      const value = await poll(ctx, () => locator.getAttribute('aria-current', { timeout: ctx.timeout }), held => held === 'true')
      if (value !== 'true') throw new Error(`${role} "${name}" is not the current one`)
    }
  },
  tally: {
    arity: 2,
    run: async (ctx, role, n) => {
      await rendered(ctx.page)
      const locator = ctx.page.getByRole(role)
      const seen = await poll(ctx, () => locator.count(), held => held === Number(n))
      if (seen !== Number(n)) throw new Error(`${seen} ${role} element(s) are shown, not ${n}`)
    }
  },
  absent: {
    arity: 1,
    run: async (ctx, text) => {
      const shown = await ctx.page.getByText(text, { exact: false }).filter({ visible: true }).count()
      if (shown > 0) throw new Error(`"${text}" is shown ${shown} time(s)`)
    }
  },
  unsaid: {
    arity: 1,
    run: async (ctx, text) => {
      const shown = await ctx.page.locator('#scroll').getByText(text, { exact: false }).filter({ visible: true }).count()
      if (shown > 0) throw new Error(`"${text}" is in the thread ${shown} time(s)`)
    }
  },
  called: {
    arity: 3,
    run: async (ctx, method, json, n) => {
      const check = { method, expected: JSON.parse(json), n: Number(n) }
      const seen = await poll(ctx, async () => callsLike(ctx, check), held => held >= check.n)
      if (seen !== check.n) throw new Error(`the gateway saw ${seen} ${method} call(s) containing ${json}, not ${n}`)
      ctx.called.push(check)
    }
  },
  served: {
    arity: 'paths',
    run: async (ctx, ...paths) => {
      if (ctx.served === null) throw new Error('served needs --serve, whose folder it counts the requests of')
      const seen = await poll(ctx, async () => [...ctx.served], held => samePaths(held, paths))
      if (!samePaths(seen, paths)) throw new Error(`the served folder was asked for ${JSON.stringify(sortedPaths(seen))}, not ${JSON.stringify(sortedPaths(paths))}`)
      ctx.servedLast = paths
    }
  },
  reached: {
    arity: 3,
    run: async (ctx, method, json, n) => {
      const check = { method, expected: JSON.parse(json), n: Number(n) }
      const seen = await poll(ctx, async () => callsLike(ctx, check), held => held >= check.n)
      if (seen < check.n) throw new Error(`the gateway saw ${seen} ${method} call(s) containing ${json}, fewer than ${n}`)
    }
  },
  activity: {
    arity: 2,
    run: async (ctx, name, state) => {
      if (!ACTIVITIES.includes(state)) throw new Error(`activity takes ${ACTIVITIES.join(', ')}, not "${state}"`)
      const row = ctx.page.locator('.bots .bot-row').filter({ has: matching(ctx.page, 'button', name) }).first()
      const read = () => row.evaluate(element => {
        const mark = element.querySelector('.bot-activity')
        const dot = mark?.querySelector('span')
        return {
          row: element.getAttribute('data-activity') ?? 'none', mark: mark?.getAttribute('data-activity') ?? 'none',
          animation: dot ? getComputedStyle(dot).animationName : 'none', color: mark ? getComputedStyle(mark).backgroundColor : 'none'
        }
      }, undefined, { timeout: ctx.timeout })
      const seen = await poll(ctx, read, found => found.row === state && found.mark === state)
      log(ctx, `  "${name}" shows ${seen.row}, its mark ${seen.mark} in ${seen.color}, its first dot animated by ${seen.animation}`)
      if (seen.row !== state || seen.mark !== state) throw new Error(`"${name}" shows ${seen.row} with a ${seen.mark} mark, not ${state}`)
    }
  },
  pressed: {
    arity: 3,
    run: async (ctx, role, name, value) => {
      if (value !== 'true' && value !== 'false') throw new Error(`pressed takes "true" or "false", not "${value}"`)
      const locator = byRole(ctx.page, role, name)
      const held = await poll(ctx, () => locator.getAttribute('aria-pressed', { timeout: ctx.timeout }), found => found === value)
      if (held !== value) throw new Error(`${role} "${name}" has aria-pressed ${JSON.stringify(held)}, not ${value}`)
    }
  },
  switched: {
    arity: 3,
    run: async (ctx, role, name, value) => {
      if (value !== 'on' && value !== 'off') throw new Error(`switched takes "on" or "off", not "${value}"`)
      const locator = byRole(ctx.page, role, name)
      const read = async () => `${(await locator.isEnabled({ timeout: ctx.timeout })) ? 'enabled' : 'disabled'} ${(await locator.isChecked({ timeout: ctx.timeout })) ? 'on' : 'off'}`
      const held = await poll(ctx, read, found => found === `enabled ${value}`)
      if (held !== `enabled ${value}`) throw new Error(`${role} "${name}" is ${held}, not enabled ${value}`)
    }
  },
  avatar: {
    arity: 2,
    run: async (ctx, name, drawn) => {
      if (drawn !== 'picture' && drawn !== 'letter') throw new Error(`avatar takes "picture" or "letter", not "${drawn}"`)
      const row = byRole(ctx.page, 'button', name)
      const read = () => row.evaluate(button => {
        const image = button.querySelector('img.avatar')
        if (image !== null) return image.complete && image.naturalWidth > 0 ? 'picture' : 'broken picture'
        return button.querySelector('span.avatar')?.textContent ? 'letter' : 'nothing'
      }, undefined, { timeout: ctx.timeout })
      const held = await poll(ctx, read, found => found === drawn)
      log(ctx, `  the avatar of "${name}" draws ${held}`)
      if (held !== drawn) throw new Error(`the avatar of "${name}" draws ${held}, not a ${drawn}`)
    }
  },
  'working-mark': {
    arity: 2,
    run: async (ctx, drawn, motion) => {
      if (drawn !== 'picture' && drawn !== 'face') throw new Error(`working-mark takes "picture" or "face", not "${drawn}"`)
      if (motion !== 'hopping' && motion !== 'still') throw new Error(`working-mark takes "hopping" or "still", not "${motion}"`)
      const mark = ctx.page.locator('#transcript .tip.pet .face').last()
      const read = () => mark.evaluate(element => {
        const loaded = element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0
        const running = element.getAnimations().filter(animation => animation.animationName === 'hop' && animation.playState === 'running' && Number(animation.effect?.getTiming().duration) > 0)
        const words = [...element.closest('.tip').children].filter(child => child !== element && !child.matches('.sr, .elapsed')).map(child => child.textContent).join(' ').trim()
        const read = [...element.closest('.tip').querySelectorAll(':scope > .sr')].map(child => child.textContent).join(' ').trim()
        return {
          drawn: element instanceof HTMLImageElement ? (loaded ? 'picture' : 'unloaded picture') : 'face',
          motion: running.length > 0 ? 'hopping' : 'still',
          size: Math.round(element.getBoundingClientRect().width),
          animations: running.map(animation => `${animation.animationName} ${animation.effect.getTiming().duration} ms`).join(', ') || 'none',
          words,
          read
        }
      }, undefined, { timeout: ctx.timeout })
      const fits = found => found.drawn === drawn && found.motion === motion && found.size === WORKING_MARK_SIZES[drawn]
        && (drawn === 'picture' ? found.words === '' && found.read !== '' : found.words !== '')
      const held = await poll(ctx, read, fits)
      log(ctx, `  the working mark is a ${held.size} px ${held.drawn}, ${held.motion} (${held.animations}), beside "${held.words}", read out as "${held.read}"`)
      if (!fits(held)) throw new Error(`the working mark is a ${held.drawn}, ${held.motion}, beside "${held.words}", not a ${WORKING_MARK_SIZES[drawn]} px ${drawn}, ${motion}${drawn === 'picture' ? ' with its words for screen readers only' : ' beside its words'}`)
    }
  },
  tile: {
    arity: 2,
    run: async (ctx, name, drawn) => {
      if (drawn !== 'picture' && drawn !== 'letter' && drawn !== 'blank') throw new Error(`tile takes "picture", "letter" or "blank", not "${drawn}"`)
      const card = ctx.page.locator('li.hub-card').filter({ has: ctx.page.locator('.hub-name', { hasText: name }) }).first()
      const read = () => card.evaluate(item => {
        const tile = item.querySelector('.hub-tile')
        const image = tile?.querySelector('img')
        if (image) return image.complete && image.naturalWidth > 0 ? 'picture' : 'unloaded picture'
        return tile?.textContent ? 'letter' : 'blank'
      }, undefined, { timeout: ctx.timeout })
      const held = await poll(ctx, read, found => found === drawn)
      log(ctx, `  the tile of "${name}" draws ${held}`)
      if (held !== drawn) throw new Error(`the tile of "${name}" draws ${held}, not a ${drawn}`)
    }
  },
  'paste-image': {
    arity: 1,
    run: async (ctx, path) => {
      const bytes = readFileSync(resolve(process.cwd(), path)).toString('base64')
      await ctx.app.evaluate(({ clipboard, ClipboardItem }, png) =>
        clipboard.write([new ClipboardItem({ 'image/png': new Blob([Buffer.from(png, 'base64')], { type: 'image/png' }) })]), bytes)
      await ctx.page.getByLabel('Message Hermes', { exact: true }).focus({ timeout: ctx.timeout })
      await ctx.page.keyboard.press('Control+V')
    }
  },
  put: {
    arity: 2,
    run: async (ctx, from, to) => {
      if (!isAbsolute(to)) throw new Error(`put writes to an absolute path, not ${JSON.stringify(to)}`)
      mkdirSync(dirname(to), { recursive: true })
      copyFileSync(join(REPO, from), to)
    }
  },
  'drag-file': {
    arity: 1,
    run: async (ctx, name) => {
      ctx.dragged = await ctx.page.evaluateHandle(fileName => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([new Uint8Array([1, 2, 3])], fileName))
        return transfer
      }, name)
      const thread = ctx.page.locator('#scroll')
      for (const type of ['dragenter', 'dragover']) await thread.dispatchEvent(type, { dataTransfer: ctx.dragged }, { timeout: ctx.timeout })
    }
  },
  'drop-file': {
    arity: 0,
    run: async ctx => {
      if (!ctx.dragged) throw new Error('drop-file needs a drag-file step before it')
      await ctx.page.locator('#scroll').dispatchEvent('drop', { dataTransfer: ctx.dragged }, { timeout: ctx.timeout })
      ctx.dragged = null
    }
  },
  drafts: {
    arity: 1,
    run: async (ctx, n) => {
      const held = await poll(ctx, async () => draftsOnDisk(ctx), files => files.length === Number(n))
      for (const { name, body } of held) log(ctx, `  ${name}: ${body}`)
      if (held.length !== Number(n)) throw new Error(`the drafts folder holds ${held.length} draft file(s), not ${n}`)
    }
  },
  answered: {
    arity: 3,
    run: async (ctx, method, json, n) => {
      const check = { method, expected: JSON.parse(json), n: Number(n) }
      const seen = await poll(ctx, async () => answersLike(ctx, check), held => held >= check.n)
      if (seen !== check.n) throw new Error(`the gateway saw ${seen} answer(s) to a ${method} request containing ${json}, not ${n}`)
      ctx.answered.push(check)
    }
  },
  quiet: {
    arity: 0,
    run: async ctx => {
      if (ctx.errors.length > 0) throw new Error(`the window logged ${ctx.errors.length} error(s): ${ctx.errors[0]}`)
    }
  },
  timed: { arity: 4, run: async (ctx, label, role, name, until) => timeClick(ctx, label, role, name, until) },
  'quiet-except': {
    arity: 1,
    run: async (ctx, pattern) => {
      if (!isPattern(pattern)) throw new Error(`quiet-except takes a /regex/, not ${JSON.stringify(pattern)}`)
      const allowed = new RegExp(pattern.slice(1, -1))
      const [passed, others] = [ctx.errors.filter(error => allowed.test(error)), ctx.errors.filter(error => !allowed.test(error))]
      log(ctx, `  ${passed.length} error(s) matched ${pattern}`)
      if (others.length > 0) throw new Error(`the window logged ${others.length} other error(s): ${others[0]}`)
    }
  }
}

/**
 * Runs in the page. Arms a capture-phase click listener and resolves with the ms from the next click's
 * `timeStamp` to the task after the first frame in which `until` holds, so that frame has been produced,
 * and with the longest wait from the click or a frame to the next frame meanwhile.
 * The condition is read at the start of each frame, before its layout.
 */
function armTimer({ until, timeout }) {
  const visible = element => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.getClientRects().length > 0
  const holding = element => {
    const inner = [...element.children].filter(child => child.textContent.includes(until.text))
    return inner.length === 0 ? visible(element) : inner.some(holding)
  }
  const holds = () => until.kind === 'visible'
    ? [...document.querySelectorAll(until.css)].some(visible)
    : [...document.querySelectorAll(until.css)].some(scope => scope.textContent.includes(until.text) && holding(scope))
  if (holds()) return { already: true }
  globalThis.highwingVerifyTimer = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the condition did not hold within ${timeout} ms of the click`)), timeout)
    addEventListener('click', event => {
      const clicked = event.timeStamp
      globalThis.highwingVerifyClicked = clicked
      let [last, longest] = [clicked, 0]
      const frame = () => requestAnimationFrame(at => {
        longest = Math.max(longest, at - last)
        last = at
        if (!holds()) return frame()
        const painted = new MessageChannel()
        painted.port1.onmessage = () => {
          clearTimeout(timer)
          resolve({ took: performance.now() - clicked, longest })
        }
        painted.port2.postMessage(null)
      })
      frame()
    }, { capture: true, once: true })
  })
  return { already: false }
}

function parseUntil(until) {
  const [, kind, rest] = /^(text|visible):(.+)$/s.exec(until) ?? []
  if (kind === 'visible') return { kind, css: rest }
  const colon = rest?.indexOf(':') ?? -1
  if (kind === 'text' && colon > 0 && colon < rest.length - 1) return { kind, css: rest.slice(0, colon), text: rest.slice(colon + 1) }
  throw new Error(`timed takes text:<css with no colon>:<text> or visible:<css>, not ${JSON.stringify(until)}`)
}

/**
 * Stamps each gateway call with the wall-clock ms at which this process first read it from the calls
 * file, which main appends to as each call arrives. Read every ms, so a stamp is late by a ms or two.
 */
function watchCalls(ctx) {
  const seen = []
  let read = existsSync(ctx.calls) ? statSync(ctx.calls).size : 0
  const take = () => {
    const size = existsSync(ctx.calls) ? statSync(ctx.calls).size : 0
    if (size <= read) return
    const at = Date.now()
    const fd = openSync(ctx.calls, 'r')
    const chunk = Buffer.alloc(size - read)
    readSync(fd, chunk, 0, chunk.length, read)
    closeSync(fd)
    const text = chunk.toString('utf8')
    const whole = text.lastIndexOf('\n') + 1
    read += Buffer.byteLength(text.slice(0, whole))
    for (const line of text.slice(0, whole).split('\n').filter(Boolean)) seen.push({ frame: JSON.parse(line), at })
  }
  const timer = setInterval(take, 1)
  return () => {
    clearInterval(timer)
    take()
    return seen.filter(({ frame }) => typeof frame.method === 'string').map(({ frame: { method, params = {} }, at }) => ({
      call: [method, params.profile, params.session_id ?? params.title, params.scope].filter(part => part !== undefined).join(' '), at
    }))
  }
}

/** Samples the renderer through CDP and main through its own inspector, every 100 µs, until the returned stop is called with a file stem. */
async function startProfiles(ctx) {
  const renderer = await ctx.page.context().newCDPSession(ctx.page)
  await renderer.send('Profiler.enable')
  await renderer.send('Profiler.setSamplingInterval', { interval: 100 })
  await renderer.send('Profiler.start')
  await ctx.app.evaluate(async () => {
    const { Session } = process.getBuiltinModule('node:inspector')
    const session = new Session()
    session.connect()
    const post = (method, params = {}) => new Promise((done, failed) => session.post(method, params, (error, result) => (error ? failed(error) : done(result))))
    await post('Profiler.enable')
    await post('Profiler.setSamplingInterval', { interval: 100 })
    await post('Profiler.start')
    globalThis.highwingVerifyProfiler = { session, post }
  })
  return async stem => {
    const { profile } = await renderer.send('Profiler.stop')
    await renderer.detach()
    const main = await ctx.app.evaluate(async () => {
      const { session, post } = globalThis.highwingVerifyProfiler
      const { profile } = await post('Profiler.stop')
      session.disconnect()
      delete globalThis.highwingVerifyProfiler
      return JSON.stringify(profile)
    })
    writeFileSync(join(ctx.evidence, `${stem}.renderer.cpuprofile`), JSON.stringify(profile))
    writeFileSync(join(ctx.evidence, `${stem}.main.cpuprofile`), main)
    log(ctx, `  saved ${stem}.renderer.cpuprofile and ${stem}.main.cpuprofile`)
  }
}

async function timeClick(ctx, label, role, name, until) {
  const condition = parseUntil(until)
  const target = byRole(ctx.page, role, name)
  await target.waitFor({ state: 'visible', timeout: ctx.timeout })
  const stopProfiles = ctx.cpuProfile ? await startProfiles(ctx) : null
  const armed = await ctx.page.evaluate(armTimer, { until: condition, timeout: ctx.timeout })
  if (armed.already) throw new Error(`${until} already held before the click, so there is nothing to time`)
  const stopWatching = watchCalls(ctx)
  await target.click({ timeout: ctx.timeout })
  const shots = ctx.timedShots.map(async at => {
    await ctx.page.waitForFunction(at => performance.now() - globalThis.highwingVerifyClicked >= at, at, { polling: 'raf', timeout: ctx.timeout })
    await ctx.page.screenshot({ path: join(ctx.evidence, `${label}-at-${at}ms.png`), animations: 'disabled', caret: 'hide' })
  })
  const { took, longest, clickedAt } = await ctx.page.evaluate(async () => ({ ...(await globalThis.highwingVerifyTimer), clickedAt: performance.timeOrigin + globalThis.highwingVerifyClicked }))
  const ms = Math.round(took * 10) / 10
  const frameMs = Math.round(longest * 10) / 10
  const calls = stopWatching().map(({ call, at }) => ({ call, atMs: Math.round(at - clickedAt) }))
  await Promise.all(shots)
  await stopProfiles?.(label)
  appendFileSync(join(ctx.evidence, 'timings.jsonl'), `${JSON.stringify({ label, ms, frameMs, latencyMs: ctx.latencyMs, calls })}\n`)
  log(ctx, `timed ${label}: ${ms} ms, longest frame ${frameMs} ms`)
  const inside = calls.filter(({ atMs }) => atMs <= ms)
  log(ctx, `  gateway calls before the result was drawn: ${inside.length === 0 ? 'none' : inside.map(({ call, atMs }) => `${call} at ${atMs} ms`).join(', ')}`)
  for (const at of ctx.timedShots) log(ctx, `  saved ${label}-at-${at}ms.png`)
}

/** The fixture's dev server, as this run serves it. */
const served = (ctx, text) => (ctx.origin === null ? text : text.replaceAll(DEV_ORIGIN, ctx.origin))

/** Reads the pane's page in main: the view main drew over the window, beside the window's own. null while there is none. */
const inPreview = (ctx, what) => ctx.app.evaluate(async ({ BrowserWindow }, [what, home]) => {
  const window = BrowserWindow.getAllWindows().find(held => held.webContents.getURL() === home)
  const view = window?.contentView.children.find(child => child.webContents !== undefined && child.webContents !== window.webContents)
  if (view === undefined || view.webContents.isDestroyed()) return null
  const contents = view.webContents
  if (what === 'text') return contents.executeJavaScript('document.body ? document.body.innerText : ""')
  const state = { url: contents.getURL(), loading: contents.isLoading(), visible: view.getVisible(), bounds: view.getBounds() }
  if (what === 'state' || !state.visible) return state
  return { ...state, png: (await contents.capturePage()).toPNG().toString('base64') }
}, [what, ctx.home])

async function inFrame(ctx, title, read) {
  const element = await ctx.page.locator(`iframe[title=${JSON.stringify(title)}]`).first().elementHandle({ timeout: 1000 })
  const frame = await element?.contentFrame()
  if (!frame) return null
  return frame.evaluate(read)
}

async function poll(ctx, read, done) {
  const deadline = Date.now() + ctx.timeout
  for (;;) {
    const held = await read()
    if (done(held) || Date.now() > deadline) return held
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

const contains = (actual, expected) => expected !== null && typeof expected === 'object' && !Array.isArray(expected)
  ? actual !== null && typeof actual === 'object' && Object.entries(expected).every(([key, value]) => contains(actual[key], value))
  : JSON.stringify(actual) === JSON.stringify(expected)

function callsLike(ctx, { method, expected }) {
  if (!existsSync(ctx.calls)) return 0
  return readFileSync(ctx.calls, 'utf8').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line))
    .filter(frame => frame.method === method && contains(frame.params, expected)).length
}

/** A result or error frame names only the id of the request it answers. The fixture's request frames say which method that id is. */
function answersLike(ctx, { method, expected }) {
  if (!existsSync(ctx.calls)) return 0
  const lines = path => readFileSync(path, 'utf8').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line))
  const asked = new Set(lines(ctx.fixture).filter(step => step.push?.method === method && step.push.id !== undefined).map(step => step.push.id))
  return lines(ctx.calls).filter(frame => frame.method === undefined && asked.has(frame.id) && contains(frame, expected)).length
}

const isPattern = name => /^\/.+\/$/.test(name)
const nameMatcher = name => (isPattern(name) ? new RegExp(name.slice(1, -1)) : name)
const matching = (page, role, name) => page.getByRole(role, { name: nameMatcher(name), exact: true })
const byRole = (page, role, name) => (isPattern(name) ? matching(page, role, name).first() : matching(page, role, name))
/** With a modal dialog open nothing behind it takes input, so a step that acts on a control looks only inside the dialog. */
async function actable(page, role, name) {
  const modal = page.locator('dialog:modal')
  return (await modal.count()) > 0 ? byRole(modal.last(), role, name) : byRole(page, role, name)
}

const fail = message => {
  console.error(`highwing-verify: ${message}`)
  process.exit(1)
}

function parseOptions(argv, known) {
  const options = {}
  const rest = []
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (!arg.startsWith('--') || (arg === '--wait' && argv[index - 1] === 'shot')) { rest.push(arg); continue }
    const [key, inline] = arg.slice(2).split(/=(.*)/s)
    if (!(key in known)) fail(`unknown option --${key}`)
    options[key] = known[key] === 'flag' ? true : inline ?? argv[++index]
  }
  return { options, rest }
}

const electronBinary = () => {
  let pathFile
  try { pathFile = join(dirname(requireDesktop.resolve('electron/package.json')), 'path.txt') } catch { return null }
  return existsSync(pathFile) ? join(dirname(pathFile), 'dist', readFileSync(pathFile, 'utf8').trim()) : null
}

const newestMtime = dir => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .reduce((newest, entry) => Math.max(newest, statSync(join(entry.parentPath, entry.name)).mtimeMs), 0)

const SOURCES = [join(DESKTOP, 'src'), join(REPO, 'packages/hermes/src'), join(REPO, 'packages/thread/src')]
const buildIsStale = () => !existsSync(MAIN_JS) || Math.max(...SOURCES.map(newestMtime), statSync(join(DESKTOP, 'electron.vite.config.ts')).mtimeMs) > newestMtime(join(DESKTOP, 'out'))

const tsxLoader = () => {
  try { return pathToFileURL(createRequire(join(REPO, 'package.json')).resolve('tsx')).href } catch { return null }
}

/** The pids of fake tools from `bin` that are still running. The app must leave none behind when it quits. */
const toolsRunning = bin => readdirSync('/proc').filter(entry => /^\d+$/.test(entry)).filter(pid => {
  try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(bin) } catch { return false }
})

const pngSize = path => {
  const fd = openSync(path, 'r')
  const header = Buffer.alloc(24)
  readSync(fd, header, 0, 24, 0)
  closeSync(fd)
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) }
}

const alive = pid => {
  try { process.kill(pid, 0); return true } catch { return false }
}

/** A process and every process under it, the main process first. */
function processTree(root) {
  const parents = new Map()
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8')
      parents.set(Number(entry), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]))
    } catch {}
  }
  const tree = [root]
  for (let i = 0; i < tree.length; i++) for (const [pid, parent] of parents) if (parent === tree[i]) tree.push(pid)
  return tree
}

const unitOf = pid => readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('/').pop()

function scopeProcesses(unit) {
  const group = spawnSync('systemctl', ['--user', 'show', '--property=ControlGroup', '--value', unit], { encoding: 'utf8' }).stdout.trim()
  const procs = join('/sys/fs/cgroup', group, 'cgroup.procs')
  return group !== '' && existsSync(procs) ? readFileSync(procs, 'utf8').split('\n').filter(Boolean).length : 0
}

/** The app laid out as the Arch package installs it: Electron's files, its binary hard-linked as highwing, and the staged build in resources/app. Chromium names its systemd scope after the app found there. It sits beside node_modules, because a hard link can't reach /tmp. */
function packagedApp(runId, electron) {
  const dir = join(PACKAGED_ROOT, runId)
  const dist = dirname(electron)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, 'resources'), { recursive: true })
  for (const entry of readdirSync(dist)) if (entry !== basename(electron) && entry !== 'resources') symlinkSync(join(dist, entry), join(dir, entry))
  for (const entry of readdirSync(join(dist, 'resources'))) if (entry !== 'default_app.asar') symlinkSync(join(dist, 'resources', entry), join(dir, 'resources', entry))
  linkSync(electron, join(dir, 'highwing'))
  const staged = spawnSync(process.execPath, [join(REPO, 'scripts/package-linux.mjs'), join(dir, 'resources/app'), '--app', DESKTOP], { cwd: REPO, encoding: 'utf8' })
  if (staged.status !== 0) fail(`package-linux could not stage the build: ${staged.stderr.trim()}`)
  return join(dir, 'highwing')
}

/** The Arch package's launcher, started from a scope of its own as a terminal or an agent session starts it, so end-launcher can stop that scope. */
function launcherFor(scratch, runId, electron) {
  const unit = `highwing-verify-${runId.replace(/[^A-Za-z0-9_.-]/g, '_')}-launcher.scope`
  const binary = packagedApp(runId, electron)
  const wrapper = join(scratch, 'highwing.sh')
  writeFileSync(wrapper, readFileSync(join(REPO, 'packaging/arch/highwing.sh'), 'utf8').replaceAll('/usr/lib/highwing/highwing', binary))
  const shim = join(scratch, 'launch.sh')
  writeFileSync(shim, `#!/usr/bin/bash\nexec systemd-run --user --scope --quiet --collect --unit=${unit} -- "${wrapper}" "$@"\n`)
  for (const script of [wrapper, shim]) chmodSync(script, 0o755)
  return { unit, shim }
}

const instances = () => existsSync(SCRATCH_ROOT)
  ? readdirSync(SCRATCH_ROOT).map(run => ({ run, pidFile: join(SCRATCH_ROOT, run, 'pid') }))
    .filter(({ pidFile }) => existsSync(pidFile))
    .map(({ run, pidFile }) => ({ run, pid: Number(readFileSync(pidFile, 'utf8')) }))
  : []

function doctor() {
  const checks = [
    ['node >= 22', Number(process.versions.node.split('.')[0]) >= 22, process.versions.node],
    ['xvfb-run on PATH', spawnSync('which', ['xvfb-run']).status === 0, 'needed so no window opens on the desktop'],
    ['magick on PATH', spawnSync('which', ['magick']).status === 0, 'needed by compare'],
    ['playwright-core installed', (() => { try { return Boolean(requireDesktop.resolve('playwright-core')) } catch { return false } })(), 'pnpm install'],
    ['electron binary downloaded', Boolean(electronBinary()) && existsSync(electronBinary()), electronBinary() ?? 'run: pnpm install, then node -e "require(\'electron\')" in apps/desktop'],
    ['build present and newer than sources', !buildIsStale(), 'run: highwing-verify.mjs build'],
    ['tsx installed', Boolean(tsxLoader()), 'needed to run the fake host; pnpm install']
  ]
  for (const [name, ok, detail] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  (${detail})`}`)
  const running = instances().filter(({ pid }) => alive(pid))
  console.log(running.length === 0 ? 'ok   no verify instance running' : `note ${running.length} verify instance(s) running: ${running.map(({ run, pid }) => `${run} pid ${pid}`).join(', ')}`)
  process.exit(checks.every(([, ok]) => ok) ? 0 : 1)
}

function build() {
  const result = spawnSync('pnpm', ['--filter', '@highwing/desktop', 'build'], { cwd: REPO, stdio: 'inherit' })
  process.exit(result.status ?? 1)
}

function requestText(fixturePath) {
  for (const line of readFileSync(fixturePath, 'utf8').split('\n').slice(1)) {
    if (!line.trim()) continue
    const step = JSON.parse(line)
    if (step.await === 'prompt.submit') return step.params.text
  }
  fail(`${fixturePath} has no prompt.submit step, so @request means nothing`)
}

const MASK = '•••'
function expand(ctx, text) {
  if (text === '@request') return requestText(ctx.fixture ?? fail('@request needs --fixture'))
  if (text === '@webapp') return ctx.web?.url ?? fail('@webapp needs --fake-webapp or --webapp-url')
  return text
}

const PRIVATE_FIELDS = 'input[type=password], [data-private] input'

async function secretField(ctx, verb, label, text) {
  const field = ctx.page.getByLabel(label, { exact: true })
  const secret = await field.evaluate((input, selector) => input.matches(selector), PRIVATE_FIELDS, { timeout: ctx.timeout })
  if (secret) {
    ctx.secretLabels.add(label)
    if (text !== '') ctx.secrets.add(text)
  }
  log(ctx, `${verb} ${JSON.stringify(label)} ${secret ? JSON.stringify(MASK) : JSON.stringify(text)}`)
  return field
}

/** Each way a typed password can be written: as typed, and escaped inside a JSON or YAML string. */
const writtenForms = secret => [secret, JSON.stringify(secret).slice(1, -1)]

// Only the host as a name of its own, or a URL's: a short name such as hermes must not rewrite /home/user/.hermes or hermes.example.com.
const hostPattern = host => {
  const name = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<=//)${name}(?![\\w-]|\\.\\w)|(?<![\\w./-])${name}(?![\\w/-]|\\.\\w)`, 'g')
}
const aliased = (ctx, text) => (ctx.realHost === null ? text : text.replace(hostPattern(ctx.realHost), STAND_IN_HOST))

const masked = (ctx, text) => aliased(ctx, [...ctx.secrets].flatMap(writtenForms).reduce((out, form) => out.split(form).join(MASK), text))

/** A snapshot writes a textbox's value after its name, escaped. A password field's value is replaced before anything matches on it. */
function maskedSnapshot(snapshot, labels) {
  const names = labels.map(label => `- textbox ${JSON.stringify(label)}`)
  return snapshot.split('\n').map(line => {
    const head = line.trimStart()
    if (!names.some(name => head === name || head.startsWith(`${name}:`) || head.startsWith(`${name} [`))) return line
    const colon = line.indexOf(': ', line.length - head.length)
    return colon === -1 ? line : `${line.slice(0, colon)}: ${MASK}`
  }).join('\n')
}

async function capture(ctx, path, options) {
  await ctx.page.evaluate(([selector, mask, hostSource, standIn]) => {
    globalThis.highwingVerifyTyped = new Map([...document.querySelectorAll(selector)].filter(input => input.value !== '').map(input => [input, input.value]))
    for (const input of globalThis.highwingVerifyTyped.keys()) input.value = mask
    globalThis.highwingVerifyNamed = []
    if (hostSource === null) return
    const alias = text => text.replace(new RegExp(hostSource, 'g'), standIn)
    for (const input of document.querySelectorAll('input, textarea')) {
      if (globalThis.highwingVerifyTyped.has(input) || alias(input.value) === input.value) continue
      globalThis.highwingVerifyTyped.set(input, input.value)
      input.value = alias(input.value)
    }
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
      const drawn = alias(node.data)
      if (drawn === node.data) continue
      globalThis.highwingVerifyNamed.push([node, node.data, drawn])
      node.data = drawn
    }
  }, [PRIVATE_FIELDS, MASK, ctx.realHost === null ? null : hostPattern(ctx.realHost).source, STAND_IN_HOST])
  try {
    await ctx.page.screenshot({ path, ...options })
    const shown = await ctx.page.locator(PRIVATE_FIELDS).evaluateAll((inputs, mask) => inputs.filter(input => input.value !== '' && input.value !== mask).length, MASK)
    if (shown > 0) ctx.exposed.push(path)
  } finally {
    await ctx.page.evaluate(() => {
      for (const [input, value] of globalThis.highwingVerifyTyped ?? []) input.value = value
      for (const [node, text, drawn] of globalThis.highwingVerifyNamed ?? []) if (node.data === drawn) node.data = text
      delete globalThis.highwingVerifyTyped
      delete globalThis.highwingVerifyNamed
    })
  }
}

const filesUnder = dir => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)) : [])

function leaked(ctx, tokens = []) {
  const forms = [...ctx.secrets].flatMap(writtenForms)
  const holds = (path, texts) => texts.length > 0 && texts.some(text => readFileSync(path, 'latin1').includes(text))
  const evidence = filesUnder(ctx.evidence).filter(path => !path.endsWith('.png'))
  return [
    ...ctx.exposed,
    ...evidence.filter(path => forms.some(form => readFileSync(path, 'utf8').includes(form))),
    ...[...evidence, ...filesUnder(ctx.userData)].filter(path => holds(path, tokens))
  ]
}

const signInPages = ctx => opensRecorded(ctx).filter(call => call.action === 'browse' && call.url.startsWith(`${ctx.web?.url}/auth/native/authorize?`)).map(call => call.url)

function log(ctx, line) {
  const stamped = `${new Date().toISOString()} ${masked(ctx, line)}`
  console.log(stamped)
  appendFileSync(join(ctx.evidence, 'steps.log'), `${stamped}\n`)
}

function draftsOnDisk(ctx) {
  const dir = join(ctx.userData, 'drafts')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(name => name.endsWith('.json')).sort().map(name => {
    const raw = readFileSync(join(dir, name), 'utf8')
    try {
      const { key, text } = JSON.parse(raw)
      return { name, body: `key ${JSON.stringify(key)} text ${JSON.stringify(text)}` }
    } catch {
      return { name, body: `unreadable ${JSON.stringify(raw)}` }
    }
  })
}

const jsonLines = file => existsSync(file)
  ? readFileSync(file, 'utf8').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line))
  : []
const opensRecorded = ctx => jsonLines(ctx.opens)
const noticesRecorded = ctx => jsonLines(ctx.notices)
const cuesRecorded = (ctx, cue) => noticesRecorded(ctx).filter(line => line.kind === 'cue' && line.cue === cue)
const menusRecorded = ctx => jsonLines(ctx.menus)

const MENU_RETRY_MS = 200
const MENU_SETTLE_MS = 500

/** The spellchecker marks a word some time after it is typed, so the key is pressed again until a menu shows the label, or stops showing it. */
async function pressForMenu(ctx, key, label, wanted) {
  const deadline = Date.now() + ctx.timeout
  let last = null
  for (let presses = 1; Date.now() <= deadline; presses++) {
    const before = menusRecorded(ctx).length
    await ctx.page.keyboard.press(key)
    const menus = await poll(ctx, async () => menusRecorded(ctx), menus => menus.length > before)
    if (menus.length === before) throw new Error(`main recorded no menu within ${ctx.timeout} ms of pressing ${key}`)
    last = menus.at(-1)
    if (last.items.includes(label) === wanted) {
      log(ctx, `  menu ${wanted ? 'with' : 'without'} "${label}" after ${presses} press(es): ${JSON.stringify(last)}`)
      return
    }
    await new Promise(resolve => setTimeout(resolve, MENU_RETRY_MS))
  }
  throw new Error(`no menu ${wanted ? 'held' : 'left out'} "${label}" within ${ctx.timeout} ms. The last one: ${JSON.stringify(last)}`)
}

async function pollUntil(ctx, read, done) {
  const deadline = Date.now() + ctx.timeout
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error(`still ${JSON.stringify(value)} after ${ctx.timeout} ms`)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

/** Polls without backoff: Playwright's own `waitFor` spaces polls up to 500 ms apart and misses brief states. */
async function waitFor(ctx, state) {
  const locate = STATES[state] ?? fail(`unknown state "${state}". Known: ${Object.keys(STATES).join(', ')}`)
  const locator = locate(ctx.page)
  const deadline = Date.now() + ctx.timeout
  while (!(await locator.isVisible())) {
    if (Date.now() > deadline) throw new Error(`state "${state}" did not appear within ${ctx.timeout} ms`)
  }
  log(ctx, `  ${state} ${Date.now() - ctx.launched} ms after launch`)
  ctx.holding = state
}

/** Polls like `waitFor`: the control's fade ends 150 ms after the state changes, and a missed poll is a false pass. */
async function waitGone(ctx, role, name) {
  const locator = matching(ctx.page, role, name)
  const deadline = Date.now() + ctx.timeout
  while ((await locator.count()) > 0 && (await locator.first().isVisible())) {
    if (Date.now() > deadline) throw new Error(`${role} "${name}" still visible after ${ctx.timeout} ms`)
  }
}

async function checkInView(ctx, role, name) {
  const locator = byRole(ctx.page, role, name)
  await locator.first().waitFor({ state: 'visible', timeout: ctx.timeout })
  const problem = await locator.first().evaluate(element => {
    const box = element.getBoundingClientRect()
    const outside = (rect, label) => {
      const axes = [['x', 'left', 'right'], ['y', 'top', 'bottom']].filter(([, start, end]) => box[start] < rect[start] - 0.5 || box[end] > rect[end] + 0.5)
      const spans = r => axes.map(([axis, start, end]) => `${axis} ${Math.round(r[start])}..${Math.round(r[end])}`).join(', ')
      return axes.length ? `${label} spans ${spans(rect)} but the element spans ${spans(box)}` : null
    }
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(parent)
      if (/(auto|scroll|hidden|clip)/.test(overflowX + overflowY)) {
        const rect = parent.getBoundingClientRect()
        const under = parseFloat(getComputedStyle(parent).scrollPaddingBlockEnd) || 0
        const found = outside({ top: rect.top + parent.clientTop, bottom: rect.top + parent.clientTop + parent.clientHeight - under, left: rect.left + parent.clientLeft, right: rect.left + parent.clientLeft + parent.clientWidth }, `<${parent.localName}${parent.id ? `#${parent.id}` : ''}>`)
        if (found) return found
      }
    }
    return outside({ top: 0, bottom: innerHeight, left: 0, right: innerWidth }, 'window')
  })
  if (problem) throw new Error(`${role} "${name}" is not fully in view: ${problem}`)
}

async function checkPageFits(ctx) {
  const m = await ctx.page.evaluate(() => {
    const page = document.scrollingElement
    const name = el => `<${el.localName}${el.id ? `#${el.id}` : ''}${el.classList.length ? `.${[...el.classList].join('.')}` : ''}>`
    const clipped = el => {
      let block = getComputedStyle(el).position === 'absolute' ? el.offsetParent : null
      for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        if (block !== null && parent !== block) continue
        block = null
        if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(parent).overflowX + getComputedStyle(parent).overflowY)) return true
      }
      return false
    }
    const over = []
    for (const el of document.body.querySelectorAll('*')) {
      const box = el.getBoundingClientRect()
      if ((box.width === 0 && box.height === 0) || getComputedStyle(el).position === 'fixed') continue
      if ((box.bottom > innerHeight + 0.5 || box.right > innerWidth + 0.5) && !clipped(el)) over.push(`${name(el)} ends at x ${Math.round(box.right)}, y ${Math.round(box.bottom)}`)
    }
    return { height: page.scrollHeight, width: page.scrollWidth, viewHeight: page.clientHeight, viewWidth: page.clientWidth, over: over.slice(0, 8) }
  })
  log(ctx, `  page ${m.width}x${m.height} in a ${m.viewWidth}x${m.viewHeight} window`)
  for (const line of m.over) log(ctx, `  past the window: ${line}`)
  if (m.height > m.viewHeight || m.width > m.viewWidth) throw new Error(`the page scrolls: it is ${m.width}x${m.height} in a ${m.viewWidth}x${m.viewHeight} window`)
}

async function checkInside(ctx, role, name, outerRole, outerName) {
  const [inner, outer] = [byRole(ctx.page, role, name).first(), byRole(ctx.page, outerRole, outerName).first()]
  await inner.waitFor({ state: 'visible', timeout: ctx.timeout })
  await outer.waitFor({ state: 'visible', timeout: ctx.timeout })
  const [box, bounds] = await Promise.all([inner.boundingBox(), outer.boundingBox()])
  const span = ({ x, y, width, height }) => `x ${Math.round(x)}..${Math.round(x + width)}, y ${Math.round(y)}..${Math.round(y + height)}`
  if (box.x < bounds.x - 0.5 || box.y < bounds.y - 0.5 || box.x + box.width > bounds.x + bounds.width + 0.5 || box.y + box.height > bounds.y + bounds.height + 0.5) {
    throw new Error(`${role} "${name}" spans ${span(box)}, outside ${outerRole} "${outerName}" at ${span(bounds)}`)
  }
}

async function checkSameRow(ctx, role, name, otherRole, otherName) {
  const [one, other] = [byRole(ctx.page, role, name).first(), byRole(ctx.page, otherRole, otherName).first()]
  await one.waitFor({ state: 'visible', timeout: ctx.timeout })
  await other.waitFor({ state: 'visible', timeout: ctx.timeout })
  const [a, b] = await Promise.all([one.boundingBox(), other.boundingBox()])
  const middle = ({ y, height }) => y + height / 2
  log(ctx, `  ${role} "${name}" centred at y ${middle(a).toFixed(1)}, ${otherRole} "${otherName}" at y ${middle(b).toFixed(1)}`)
  if (Math.abs(middle(a) - middle(b)) > 1) throw new Error(`${role} "${name}" and ${otherRole} "${otherName}" sit on different rows`)
}

/** Where the first thread element holding the text starts, in px below the thread's visible top, two frames on. */
async function threadTopOf(ctx, text) {
  const found = ctx.page.locator('#scroll').getByText(text, { exact: false }).first()
  await found.waitFor({ state: 'attached', timeout: ctx.timeout })
  return found.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return el.getBoundingClientRect().top - document.querySelector('#scroll').getBoundingClientRect().top
  }, undefined, { timeout: ctx.timeout })
}

async function checkOneLine(ctx, text) {
  const matches = ctx.page.getByText(text, { exact: true }).filter({ visible: true })
  await matches.first().waitFor({ state: 'visible', timeout: ctx.timeout })
  const lines = await matches.evaluateAll(elements => elements.map(el => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size
  }))
  log(ctx, `  "${text}" draws on ${lines.join(', ')} line(s) in ${lines.length} place(s)`)
  if (lines.some(count => count > 1)) throw new Error(`"${text}" breaks across ${Math.max(...lines)} lines`)
}

async function checkFlush(ctx, css, otherCss) {
  const [one, other] = [ctx.page.locator(css).first(), ctx.page.locator(otherCss).first()]
  await one.waitFor({ state: 'visible', timeout: ctx.timeout })
  await other.waitFor({ state: 'visible', timeout: ctx.timeout })
  const [a, b] = await Promise.all([one.boundingBox(), other.boundingBox()])
  log(ctx, `  ${css} ends at y ${a.y + a.height}, ${otherCss} at y ${b.y + b.height}`)
  if (Math.abs(a.y + a.height - (b.y + b.height)) > 0.5) throw new Error(`${css} and ${otherCss} do not end on one line`)
}

async function checkRing(ctx, role, name) {
  const target = byRole(ctx.page, role, name).first()
  await target.waitFor({ state: 'visible', timeout: ctx.timeout })
  const ring = await target.evaluate(el => {
    const style = getComputedStyle(el)
    const box = el.getBoundingClientRect()
    return { focused: el === document.activeElement, style: style.outlineStyle, color: style.outlineColor, width: parseFloat(style.outlineWidth), offset: parseFloat(style.outlineOffset), box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom }, view: { width: innerWidth, height: innerHeight } }
  })
  if (!ring.focused) throw new Error(`${role} "${name}" does not have focus`)
  if (ring.style === 'none' || ring.width === 0) throw new Error(`${role} "${name}" draws no outline`)
  const reach = ring.offset + ring.width
  const clip = { x: Math.max(0, Math.floor(ring.box.left - reach)), y: Math.max(0, Math.floor(ring.box.top - reach)) }
  clip.width = Math.min(ring.view.width, Math.ceil(ring.box.right + reach)) - clip.x
  clip.height = Math.min(ring.view.height, Math.ceil(ring.box.bottom + reach)) - clip.y
  if (clip.width <= 0 || clip.height <= 0) throw new Error(`${role} "${name}" lies outside the window`)
  const png = await ctx.page.screenshot({ clip, animations: 'disabled', caret: 'hide' })
  const raw = spawnSync('magick', ['png:-', '-depth', '8', 'rgb:-'], { input: png, maxBuffer: 64 << 20 })
  if (raw.status !== 0) throw new Error('magick could not read the ring shot')
  const [shotWidth, shotHeight] = [png.readUInt32BE(16), png.readUInt32BE(20)]
  const want = ring.color.match(/[\d.]+/g).slice(0, 3).map(Number)
  const middle = ring.offset + ring.width / 2
  const sides = {
    top: [(ring.box.left + ring.box.right) / 2, ring.box.top - middle],
    bottom: [(ring.box.left + ring.box.right) / 2, ring.box.bottom + middle],
    left: [ring.box.left - middle, (ring.box.top + ring.box.bottom) / 2],
    right: [ring.box.right + middle, (ring.box.top + ring.box.bottom) / 2]
  }
  const missing = []
  const offscreen = []
  for (const [side, [x, y]] of Object.entries(sides)) {
    const [col, row] = [Math.floor(x - clip.x), Math.floor(y - clip.y)]
    if (col < 0 || row < 0 || col >= shotWidth || row >= shotHeight) {
      log(ctx, `  ${side} of the ring at x ${Math.floor(x)}, y ${Math.floor(y)} is offscreen, outside the ${ring.view.width}x${ring.view.height} window`)
      offscreen.push(side)
      continue
    }
    const at = 3 * (row * shotWidth + col)
    const got = [...raw.stdout.subarray(at, at + 3)]
    const off = Math.max(...got.map((value, i) => Math.abs(value - want[i])))
    log(ctx, `  ${side} of the ring at x ${Math.floor(x)}, y ${Math.floor(y)} is rgb(${got.join(', ')}), the outline is rgb(${want.join(', ')})`)
    if (off > 24) missing.push(side)
  }
  if (missing.length > 0) throw new Error(`${role} "${name}" has its focus ring cut off at the ${missing.join(', ')}`)
  if (offscreen.length === 4) throw new Error(`${role} "${name}" has no side of its focus ring inside the window`)
}

async function sizeWindow(ctx, options) {
  const [width, height] = (options.size ?? `${SIZE.width}x${SIZE.height}`).split('x').map(Number)
  ctx.size = { width, height }
  if (options['chat-only']) {
    await STATES.window(ctx.page).waitFor({ state: 'visible', timeout: ctx.timeout })
    const left = await ctx.page.evaluate(() => document.querySelector('.screen')?.getBoundingClientRect().left ?? null)
    if (left === null) throw new Error('--chat-only found no .screen to clip to')
    ctx.clip = { x: left, y: 0, width, height }
  }
  const content = { width: width + (ctx.clip?.x ?? 0), height }
  if (content.width === SIZE.width && content.height === SIZE.height) return
  await ctx.app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height)
  }, content)
  await ctx.page.waitForFunction(size => innerWidth === size.width && innerHeight === size.height, content, { timeout: ctx.timeout })
    .catch(() => { throw new Error(`the window did not become ${content.width}x${content.height}`) })
}

async function shoot(ctx, name, { pointer = 'away' } = {}) {
  const path = join(ctx.evidence, `${name}.png`)
  if (pointer === 'away') await ctx.page.mouse.move(0, 0)
  // Forced colors reverts the caret-color that caret: 'hide' sets, so a field showing a caret leaves forced colors for the capture, with its forced colors pinned (#307).
  await ctx.page.evaluate(() => {
    const field = document.activeElement
    if (!matchMedia('(forced-colors: active)').matches || field?.selectionStart == null || field.selectionStart !== field.selectionEnd) return
    const shown = getComputedStyle(field)
    const pinned = ['color', 'background-color', 'border-color', 'outline-color', 'box-shadow', 'text-shadow'].map(name => `${name}: ${shown.getPropertyValue(name)} !important;`).join(' ')
    document.head.insertAdjacentHTML('beforeend', `<style id="highwing-verify-caret">:focus { ${pinned} forced-color-adjust: none; } :focus::placeholder { forced-color-adjust: auto; }</style>`)
  })
  await capture(ctx, path, { animations: 'disabled', caret: 'hide', ...(ctx.clip && { clip: ctx.clip }) })
  await ctx.page.evaluate(() => document.getElementById('highwing-verify-caret')?.remove())
  await drawPreview(ctx, path)
  const fields = await ctx.page.locator(PRIVATE_FIELDS).evaluateAll(inputs => inputs.map(input => ({ label: input.getAttribute('aria-label') ?? '', value: input.value })))
  for (const { value } of fields) if (value !== '') ctx.secrets.add(value)
  const snapshot = maskedSnapshot(await ctx.page.locator('body').ariaSnapshot(), [...ctx.secretLabels, ...fields.map(field => field.label)])
  writeFileSync(join(ctx.evidence, `${name}.aria.txt`), masked(ctx, snapshot))
  const size = pngSize(path)
  if (size.width !== ctx.size.width || size.height !== ctx.size.height) throw new Error(`${name}.png is ${size.width}x${size.height}, not ${ctx.size.width}x${ctx.size.height}`)
  if (ctx.holding && !(await STATES[ctx.holding](ctx.page).isVisible())) {
    throw new Error(`state "${ctx.holding}" ended before ${name}.png was taken, so the shot may show a later moment`)
  }
  log(ctx, `  saved ${path} (state "${ctx.holding ?? 'none'}" still held)`)
}

/**
 * A shot can take longer than a brief state lasts, and under load a poll can miss it, so main holds the window's
 * pushes and lets them through one at a time, each drawn before the next, until the state shows. The rest wait for the shot.
 */
async function shootHeld(ctx, state, name) {
  const locator = (STATES[state] ?? fail(`unknown state "${state}". Known: ${Object.keys(STATES).join(', ')}`))(ctx.page)
  const deadline = Date.now() + ctx.timeout
  await pushes(ctx, 'hold')
  try {
    while (!(await locator.isVisible())) {
      if (Date.now() > deadline) throw new Error(`state "${state}" did not appear within ${ctx.timeout} ms`)
      await pushes(ctx, 'one')
      await ctx.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve))))
    }
    log(ctx, `  ${state} ${Date.now() - ctx.launched} ms after launch`)
    ctx.holding = state
    await shoot(ctx, name)
  } finally {
    log(ctx, `  released ${await pushes(ctx, 'all')} push(es) held during the shot`)
  }
}

/** `hold` keeps every window's `highwing:push` sends in main. `one` sends the oldest held, `all` sends the rest and stops holding. Returns how many it sent. */
async function pushes(ctx, act) {
  return ctx.app.evaluate(({ webContents }, { act, channel }) => {
    let sent = 0
    for (const contents of webContents.getAllWebContents()) {
      if (act === 'hold') {
        const send = contents.send
        const held = []
        contents.send = (...args) => void (args[0] === channel ? held.push(args) : send.apply(contents, args))
        contents.held = { send, held }
      } else if (contents.held) {
        const { send, held } = contents.held
        const out = held.splice(0, act === 'one' ? 1 : held.length)
        for (const args of out) send.apply(contents, args)
        sent += out.length
        if (act === 'all') { contents.send = send; delete contents.held }
      }
    }
    return sent
  }, { act, channel: 'highwing:push' })
}

/** A page screenshot cannot see the view main draws the previewed page in, so the view's own capture goes on top at its place. */
async function drawPreview(ctx, path) {
  const view = await inPreview(ctx, 'capture')
  if (view?.png === undefined) return
  const page = join(ctx.evidence, '.preview-capture.png')
  writeFileSync(page, Buffer.from(view.png, 'base64'))
  const at = `+${view.bounds.x - (ctx.clip?.x ?? 0)}+${view.bounds.y - (ctx.clip?.y ?? 0)}`
  const result = spawnSync('magick', [path, page, '-geometry', at, '-composite', path], { stdio: 'inherit' })
  rmSync(page, { force: true })
  if (result.status !== 0) throw new Error(`magick could not draw the previewed page onto ${path}`)
  log(ctx, `  drew the previewed page ${view.url} at ${at}`)
}

const RELEASE_NOTES = `## What's new

- **Faster chats.** A long thread opens at once.
- The bot's screen opens beside the chat when asked.
- Fixes for the *Settings* search.

Full list on the [release page](https://github.com/l0cky12/hingwing-2.0/releases).`

async function serveReleaseFeed(reply) {
  const asked = []
  const answer = (response, status, body, headers = {}) => response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))
  const server = createServer((request, response) => {
    asked.push({ path: request.url, accept: request.headers.accept })
    if (reply === 'none') return answer(response, 404, { message: 'Not Found' })
    if (reply === 'rate-limited') return answer(response, 403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' })
    if (reply === 'unreadable') return void response.writeHead(200, { 'content-type': 'application/json' }).end('{"tag_name":')
    answer(response, 200, { tag_name: `v${reply}`, name: `Highwing ${reply}`, body: RELEASE_NOTES, html_url: `https://github.com/l0cky12/hingwing-2.0/releases/tag/v${reply}`, draft: false, prerelease: false })
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const url = `http://127.0.0.1:${server.address().port}/latest`
  if (reply === 'offline') await new Promise(done => server.close(done))
  return { url, asked, close: () => (reply === 'offline' ? Promise.resolve() : new Promise(done => server.close(done))) }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' }

function serve(dir) {
  const root = resolve(process.cwd(), dir)
  if (!existsSync(root) || !statSync(root).isDirectory()) fail(`--serve needs a folder, and ${root} is not one`)
  const served = []
  const server = createServer((request, response) => {
    const asked = new URL(request.url ?? '/', 'http://x').pathname
    served.push(asked)
    if (asked.startsWith('/to/')) return void response.writeHead(302, { location: decodeURIComponent(asked.slice('/to/'.length)) }).end()
    const path = decodeURIComponent(asked)
    const file = join(root, path.endsWith('/') ? `${path}index.html` : path)
    if (!file.startsWith(`${root}${sep}`) || !existsSync(file) || !statSync(file).isFile()) return void response.writeHead(404).end()
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file))
  })
  return new Promise(done => server.listen(0, '127.0.0.1', () => done({ server, served, origin: `http://127.0.0.1:${server.address().port}` })))
}

const sortedPaths = paths => [...paths].sort()
const samePaths = (seen, expected) => JSON.stringify(sortedPaths(seen)) === JSON.stringify(sortedPaths(expected))

function parseSteps(words) {
  const steps = []
  for (let index = 0; index < words.length;) {
    const verb = words[index]
    const step = STEPS[verb] ?? fail(`unknown step "${verb}". Known: ${Object.keys(STEPS).join(', ')}`)
    if (verb === 'shot' && words[index + 1] === '--wait') {
      const [state, name] = words.slice(index + 2, index + 4)
      if (name === undefined) fail('"shot --wait" needs a state and a file stem')
      steps.push({ verb, args: [name, state] })
      index += 4
      continue
    }
    if (step.arity === 'paths') {
      if (words[index + 1] === '-') {
        steps.push({ verb, args: [] })
        index += 2
        continue
      }
      const paths = []
      while (words[index + 1 + paths.length]?.startsWith('/')) paths.push(words[index + 1 + paths.length])
      if (paths.length === 0) fail(`"${verb}" needs one or more paths that start with /, or - for none`)
      steps.push({ verb, args: paths })
      index += 1 + paths.length
      continue
    }
    const args = words.slice(index + 1, index + 1 + step.arity)
    if (args.length < step.arity) fail(`"${verb}" needs ${step.arity} argument(s)`)
    steps.push({ verb, args })
    index += 1 + step.arity
  }
  return steps
}

/** The X server on our display must be the one our own xvfb-run started, or a teardown elsewhere kills this run. */
function ownDisplay() {
  const number = (process.env.DISPLAY ?? '').replace(/^:/, '').split('.')[0]
  const lock = `/tmp/.X${number}-lock`
  const server = existsSync(lock) ? Number(readFileSync(lock, 'utf8').trim()) : NaN
  const parent = existsSync(`/proc/${server}/stat`) ? Number(readFileSync(`/proc/${server}/stat`, 'utf8').split(') ')[1]?.split(' ')[1]) : NaN
  if (parent !== process.ppid) fail(`display ${process.env.DISPLAY} belongs to another run's X server. Start this run again.`)
}

const ANSWER_CALLS = new Set(['clarify.lock', 'connection.respond'])
const ACTED_CALLS = new Set([
  'prompt.resolve_unknown', 'prompt.replace_queued', 'prompt.cancel', 'prompt.steer_queued', 'session.steer', 'session.redirect', 'session.export',
  'process.kill', 'session.control', 'rollback.list', 'rollback.diff', 'rollback.restore', 'message.react'
])

/**
 * Hermes streams a reply in pieces and may cut the dev server's URL in two. Each segment's pieces are
 * joined, the origin is put in, and the text is cut again where it was, a cut inside the URL moving to
 * its end. The offsets follow the new lengths.
 */
function serveInDeltas(steps, origin) {
  const segments = Map.groupBy(
    steps.map(step => step.push?.params).filter(params => params?.type === 'message.delta' && typeof params.payload?.text === 'string'),
    params => `${params.admission_id} ${params.payload.turn_id} ${params.payload.segment}`
  )
  const grown = origin.length - DEV_ORIGIN.length
  for (const pieces of segments.values()) {
    const old = pieces.map(params => params.payload.text).join('')
    const matches = []
    for (let at = old.indexOf(DEV_ORIGIN); at !== -1; at = old.indexOf(DEV_ORIGIN, at + 1)) matches.push({ start: at, end: at + DEV_ORIGIN.length })
    const moved = cut => {
      const inside = matches.find(({ start, end }) => start < cut && cut < end)
      const at = inside?.end ?? cut
      return at + grown * matches.filter(({ end }) => end <= at).length
    }
    const text = old.replaceAll(DEV_ORIGIN, origin)
    const first = pieces[0].payload.offset
    let from = 0
    let read = 0
    for (const params of pieces) {
      read += params.payload.text.length
      const to = moved(read)
      params.payload.text = text.slice(from, to)
      if (typeof first === 'number') params.payload.offset = first + from
      from = to
    }
  }
}

const requestMethods = steps => new Map(steps.flatMap(step => {
  if (step.push?.method !== undefined && step.push.id !== undefined) return [[step.push.id, step.push.method]]
  return step.push?.params?.type === 'connection.request' ? [[step.push.params.payload.op_id, 'connection']] : []
}))

const answerTo = step => step.answer ?? step.params?.request_id ?? step.params?.op_id

function withEdits(fixturePath, { dropAfter, models, catalog, connectors, guarded, usage, profiles, paths, createWarnings, configureClash, assetFails, images, display, titles, transcribe, speechToText, pets, cron: cronFile, memory, vault, backups, mcp, plugins, pluginCatalog, pluginRefusals, media, tools, toolsets, computerUse, taskModels, listOnly, deleteBots, deleteMs, kanban, bound, noBotChat, tree, yolo, yoloDenied, yoloElsewhereAfter, approvals, answeredElsewhere, answerHere, cancel, actedElsewhere, windowMakes, origin, attachLimit, account, stretch, rules }, out) {
  const lines = readFileSync(fixturePath, 'utf8').split('\n').filter(line => line.trim() !== '')
  const header = JSON.parse(lines[0])
  const recorded = lines.slice(1).map(line => JSON.parse(line)).map(step => stretch ? { ...step, at: step.at * Number(stretch) } : step)
  const methods = requestMethods(recorded)
  const here = new Set((answerHere ?? '').split(',').filter(Boolean))
  const wanted = step => (('answer' in step && 'result' in step) || ANSWER_CALLS.has(step.await)) && here.has(methods.get(answerTo(step)))
  const answered = answeredElsewhere ? recorded.filter(step => wanted(step) || (!('result' in step && 'answer' in step) && !ANSWER_CALLS.has(step.await))) : recorded
  const made = new Set(windowMakes?.split(',') ?? [])
  const madeHere = step => made.has(step.await) || made.has(`${step.await}:${step.params?.action ?? step.params?.key}`)
  const acted = step => ACTED_CALLS.has(step.await) || (step.await === 'config.set' && step.params?.key === 'yolo')
  let steps = actedElsewhere ? answered.filter(step => !acted(step) || madeHere(step)) : answered
  if (origin) {
    serveInDeltas(steps, origin)
    steps.splice(0, steps.length, ...steps.map(step => JSON.parse(JSON.stringify(step).replaceAll(DEV_ORIGIN, origin))))
  }
  if (cancel) {
    const [method, reason] = cancel.split('=')
    const id = steps.find(step => step.push?.method === method && step.push.id !== undefined)?.push.id ?? fail(`${fixturePath} asks no ${method} request`)
    const withdrawal = steps.find(step => step.push?.params?.type === 'request.cancel' && step.push.params.payload?.id === id) ?? fail(`${fixturePath} never cancels the ${method} request`)
    withdrawal.push.params.payload.reason = reason
    steps = steps.filter(step => step.answer !== id)
  }
  if (models) header.models = JSON.parse(readFileSync(resolve(process.cwd(), models), 'utf8'))
  if (catalog) header.catalog = JSON.parse(readFileSync(resolve(process.cwd(), catalog), 'utf8'))
  if (connectors) header.connectors = JSON.parse(readFileSync(resolve(process.cwd(), connectors), 'utf8'))
  if (guarded) header.guarded = guarded.split(',')
  if (usage) header.usage = JSON.parse(readFileSync(resolve(process.cwd(), usage), 'utf8'))
  if (profiles) {
    const { chats, relay, souls, groups, cron, skills, skillsElsewhere, turn_ms: turnMs, files, ...reply } = JSON.parse(readFileSync(resolve(process.cwd(), profiles), 'utf8'))
    header.profiles = reply
    if (chats !== undefined) header.chats = chats
    if (files !== undefined) header.files = files
    if (relay !== undefined) header.relay = relay
    if (turnMs !== undefined) header.turnMs = turnMs
    if (souls !== undefined) header.souls = souls
    if (groups !== undefined) header.groups = groups
    if (skills !== undefined) header.skills = skills
    if (skillsElsewhere !== undefined) header.skillsElsewhere = skillsElsewhere
    if (cron !== undefined) header.cron = cron
  }
  if (paths) header.paths = JSON.parse(readFileSync(resolve(process.cwd(), paths), 'utf8'))
  if (createWarnings) header.createWarnings = JSON.parse(readFileSync(resolve(process.cwd(), createWarnings), 'utf8'))
  if (configureClash) header.configureClash = configureClash
  if (assetFails) header.assetFails = assetFails
  if (images) header.images = JSON.parse(readFileSync(resolve(process.cwd(), images), 'utf8'))
  if (display) header.display = JSON.parse(readFileSync(resolve(process.cwd(), display), 'utf8'))
  if (pets) header.pets = JSON.parse(readFileSync(resolve(process.cwd(), pets), 'utf8'))
  if (memory) header.memory = JSON.parse(readFileSync(resolve(process.cwd(), memory), 'utf8'))
  if (rules) {
    let held = null
    try { held = JSON.parse(rules) } catch {}
    const lists = held !== null && typeof held === 'object' && !Array.isArray(held) ? [held.allow, held.deny] : null
    if (lists === null || !Object.keys(held).every(key => ['allow', 'deny', 'locked'].includes(key)) || lists.some(list => list !== undefined && !(Array.isArray(list) && list.every(rule => typeof rule === 'string'))) || !(held.locked === undefined || typeof held.locked === 'boolean')) {
      fail('--rules takes a JSON object of two lists of strings and an optional "locked", such as \'{"allow":["podman *"],"deny":["rm -rf /"]}\'')
    }
    header.rules = held
  }
  if (kanban) header.kanban = JSON.parse(readFileSync(resolve(process.cwd(), kanban), 'utf8'))
  if (cronFile) header.cron = JSON.parse(readFileSync(resolve(process.cwd(), cronFile), 'utf8'))
  if (titles) header.oneshot = JSON.parse(readFileSync(resolve(process.cwd(), titles), 'utf8'))
  if (transcribe) header.transcribe = JSON.parse(readFileSync(resolve(process.cwd(), transcribe), 'utf8'))
  if (speechToText) header.speechToText = speechToText === 'set'
  if (mcp) header.mcp = JSON.parse(readFileSync(resolve(process.cwd(), mcp), 'utf8'))
  if (plugins) header.plugins = JSON.parse(readFileSync(resolve(process.cwd(), plugins), 'utf8'))
  if (pluginCatalog) header.pluginCatalog = JSON.parse(readFileSync(resolve(process.cwd(), pluginCatalog), 'utf8'))
  if (pluginRefusals) header.pluginRefusals = JSON.parse(readFileSync(resolve(process.cwd(), pluginRefusals), 'utf8'))
  if (media) header.media = { ...header.media, ...JSON.parse(readFileSync(resolve(process.cwd(), media), 'utf8')) }
  if (tools) header.tools = JSON.parse(readFileSync(resolve(process.cwd(), tools), 'utf8'))
  if (toolsets) header.toolsets = JSON.parse(readFileSync(resolve(process.cwd(), toolsets), 'utf8'))
  if (computerUse) header.computerUse = JSON.parse(readFileSync(resolve(process.cwd(), computerUse), 'utf8'))
  if (taskModels) header.taskModels = JSON.parse(readFileSync(resolve(process.cwd(), taskModels), 'utf8'))
  if (listOnly) header.listOnly = true
  if (deleteBots) header.deleteBots = deleteBots
  if (deleteMs) header.deleteBotsMs = Number(deleteMs)
  if (vault) header.vault = JSON.parse(readFileSync(resolve(process.cwd(), vault), 'utf8'))
  if (backups) header.backups = JSON.parse(readFileSync(resolve(process.cwd(), backups), 'utf8'))
  if (bound) header.reach = 'profile'
  if (noBotChat) header.homeBotChat = false
  if (tree) header.tree = true
  if (yolo) header.yolo = yolo === 'on'
  if (yoloDenied) header.yoloDenied = true
  if (approvals) header.approvals = approvals
  if (attachLimit) header.attachLimits = { image: Number(attachLimit), file: Number(attachLimit) }
  if (account) header.accountUsage = JSON.parse(readFileSync(resolve(process.cwd(), account), 'utf8'))
  if (yoloElsewhereAfter) {
    const at = steps.findIndex(step => step.push?.params?.type === yoloElsewhereAfter)
    if (at === -1) fail(`${fixturePath} pushes no ${yoloElsewhereAfter} frame`)
    const { session_id, replay_epoch, seq } = steps[at].push.params
    const turnedOnAt = Math.min(steps[at].at + 50, steps[at + 1]?.at ?? Infinity)
    for (const step of steps.slice(at + 1)) {
      if (step.push?.method === 'event' && step.push.params?.session_id === session_id && Number.isInteger(step.push.params.seq)) step.push.params.seq++
    }
    const info = { jsonrpc: '2.0', method: 'event', params: { type: 'session.info', session_id, replay_epoch, seq: seq + 1, payload: { yolo: true } } }
    steps.splice(at + 1, 0, { at: turnedOnAt, push: info })
  }
  if (dropAfter) {
    const at = steps.findIndex(step => step.push?.params?.type === dropAfter || step.push?.method === dropAfter)
    if (at === -1) fail(`${fixturePath} pushes no ${dropAfter} frame`)
    const dropAt = Math.min(steps[at].at + 50, steps[at + 1]?.at ?? Infinity)
    steps.splice(at + 1, 0, { at: dropAt, drop: 1006 })
  }
  writeFileSync(out, [header, ...steps].map(line => JSON.stringify(line)).join('\n') + '\n')
  return out
}

/**
 * Starts the fake Hermes machine in its own process and resolves with the bin directory of its fake
 * ssh, tailscale and hermes. The app is then launched with that directory as its whole PATH, so it
 * cannot reach the real ones.
 */
function startFakeHost(scenario, fixture, holdAt, hermesMs, scratch, calls) {
  const child = spawn(process.execPath, ['--import', tsxLoader() ?? fail('tsx is missing; run doctor'), join(REPO, 'scripts/fake-host.ts'), scenario, fixture, ...(holdAt ? [holdAt] : []), ...(hermesMs ? ['--hermes-ms', hermesMs] : [])], {
    cwd: REPO, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, HIGHWING_FIXTURE_CALLS: calls }
  })
  writeFileSync(join(scratch, 'host-pid'), String(child.pid))
  return new Promise(resolve => {
    let text = ''
    child.stdout.on('data', chunk => {
      text += chunk
      if (!text.includes('\n')) return
      const { bin } = JSON.parse(text)
      writeFileSync(join(scratch, 'host-bin'), bin)
      resolve({ child, bin })
    })
    child.on('exit', code => fail(`the fake host exited with code ${code} before the run ended`))
  })
}

/** dbus-daemon starts activated services with its own environment, so a service started with the user's home would write the user's desktop settings. */
async function startPrivateBus(scratch, theme, log) {
  const root = join(scratch, 'bus')
  rmSync(root, { recursive: true, force: true })
  const env = { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, LANG: 'C.UTF-8', GSETTINGS_BACKEND: 'keyfile', XDG_CURRENT_DESKTOP: 'GNOME' }
  for (const [name, dir] of Object.entries({ HOME: 'home', XDG_CONFIG_HOME: 'config', XDG_DATA_HOME: 'data', XDG_CACHE_HOME: 'cache', XDG_STATE_HOME: 'state', XDG_RUNTIME_DIR: 'run' })) {
    env[name] = join(root, dir)
    mkdirSync(env[name], { recursive: true, mode: 0o700 })
  }
  const daemon = spawn('dbus-daemon', ['--session', '--nofork', '--print-address=1'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  writeFileSync(join(scratch, 'bus-pid'), String(daemon.pid))
  daemon.stderr.on('data', log)
  const address = await new Promise((resolve, reject) => {
    let text = ''
    daemon.stdout.on('data', chunk => {
      text += chunk
      if (text.includes('\n')) resolve(text.split('\n')[0].trim())
    })
    daemon.on('exit', code => reject(new Error(`dbus-daemon exited with code ${code} before it printed its address`)))
  })
  const bus = { root, daemon, address, env: { ...env, DBUS_SESSION_BUS_ADDRESS: address } }
  setSystemTheme(bus, theme)
  return bus
}

function setSystemTheme(bus, theme) {
  if (!(theme in COLOR_SCHEMES)) throw new Error(`the desktop theme is light or dark, not "${theme}"`)
  const set = spawnSync('gsettings', ['set', 'org.gnome.desktop.interface', 'color-scheme', COLOR_SCHEMES[theme]], { env: bus.env, encoding: 'utf8' })
  if (set.status !== 0) throw new Error(`gsettings could not set the run's desktop theme: ${set.stderr.trim()}`)
}

const busProcesses = bus => readdirSync('/proc').filter(name => /^\d+$/.test(name)).filter(pid => {
  try {
    return readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(`HOME=${bus.env.HOME}`)
  } catch {
    return false
  }
}).map(Number)

/** The document portal mounts a FUSE file system under the run's runtime directory, which outlives a killed portal. */
async function stopPrivateBus(bus, scratch) {
  bus.daemon.removeAllListeners('exit')
  bus.daemon.kill()
  const deadline = Date.now() + BUS_QUIT_MS
  while (busProcesses(bus).length > 0 && Date.now() < deadline) await new Promise(done => setTimeout(done, 50))
  for (const pid of busProcesses(bus)) process.kill(pid, 'SIGKILL')
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8').split('\n').map(line => line.split(' ')[4]).filter(point => point?.startsWith(`${bus.root}/`))
  for (const point of mounts) spawnSync('fusermount3', ['-u', '-z', point])
  rmSync(join(scratch, 'bus-pid'), { force: true })
  rmSync(bus.root, { recursive: true, force: true })
}

const desktopColorScheme = () => spawnSync('gsettings', ['get', 'org.gnome.desktop.interface', 'color-scheme'], { encoding: 'utf8' }).stdout.trim()

function addressOf(text) {
  const url = URL.parse(text)
  if (url === null || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.search !== '' || url.hash !== '') fail(`--webapp-url takes the http or https address of a gateway's Webapp, with no username, ? or # part`)
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`
}

function jsonLinesOf(stream) {
  const waiting = []
  const read = []
  let text = ''
  stream.on('data', chunk => {
    text += chunk
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n')) {
      const line = JSON.parse(text.slice(0, end))
      text = text.slice(end + 1)
      const next = waiting.shift()
      if (next) next(line)
      else read.push(line)
    }
  })
  return () => (read.length > 0 ? Promise.resolve(read.shift()) : new Promise(resolve => waiting.push(resolve)))
}

async function startFakeWebapp(scenario, fixture, user, scratch) {
  const child = spawn(process.execPath, ['--import', tsxLoader() ?? fail('tsx is missing; run doctor'), join(REPO, 'scripts/fake-webapp.ts'), scenario, fixture, ...(user ? [user.usernameFile, user.passwordFile] : [])], {
    cwd: REPO, stdio: ['pipe', 'pipe', 'inherit']
  })
  writeFileSync(join(scratch, 'host-pid'), String(child.pid))
  child.on('exit', code => fail(`the fake Webapp exited with code ${code} before the run ended`))
  const nextLine = jsonLinesOf(child.stdout)
  const tell = order => void child.stdin.write(`${order}\n`)
  const { url } = await nextLine()
  return { child, url, tell, secrets: async () => (tell('secrets'), (await nextLine()).secrets) }
}

function credentials(ctx) {
  const [username, password] = USER_FILES.map(name => readFileSync(process.env[name], 'utf8').replace(/\r?\n$/, ''))
  ctx.secrets.add(username).add(password)
  return { username, password }
}

const CALLBACK = /^http:\/\/127\.0\.0\.1:\d+\/callback\?/

async function signInOnPage(ctx, url, n) {
  const { username, password } = credentials(ctx)
  const { _electron } = requireDesktop('playwright-core')
  const { executable, cwd, env, scratch } = ctx.launch
  const browser = await _electron.launch({
    executablePath: executable, cwd, env, timeout: ctx.timeout,
    args: [BROWSER_JS, '--ozone-platform=x11', '--force-device-scale-factor=1', '--disable-gpu', `--user-data-dir=${join(scratch, 'browser-data')}`]
  })
  const { pid } = browser.process()
  writeFileSync(join(scratch, 'browser-pid'), String(pid))
  const first = (what, waits) => Promise.any(waits).catch(() => { throw new Error(`the browser reached ${what} within ${ctx.timeout} ms`) })
  try {
    const page = await browser.firstWindow({ timeout: ctx.timeout })
    await page.goto(url, { timeout: ctx.timeout })
    const form = page.locator('form.provider-form').first()
    const reached = await first("neither Hermes's sign-in form nor Highwing's callback", [
      form.locator('input[name=password]').waitFor({ state: 'visible', timeout: ctx.timeout }).then(() => 'form'),
      page.waitForURL(CALLBACK, { timeout: ctx.timeout }).then(() => 'callback')
    ])
    if (reached === 'form') {
      await page.screenshot({ path: join(ctx.evidence, `sign-in-page-${n}.png`) })
      await form.locator('input[name=username]').fill(username)
      await form.locator('input[name=password]').fill(password)
      await form.locator('button[type=submit]').click()
      const refused = form.locator('.form-error')
      const ended = await first("neither Highwing's callback nor an error on the form", [
        page.waitForURL(CALLBACK, { timeout: ctx.timeout }).then(() => null),
        refused.waitFor({ state: 'visible', timeout: ctx.timeout }).then(() => refused.textContent())
      ])
      if (ended !== null) throw new Error(`Hermes's sign-in page said: ${ended}`)
    }
    log(ctx, `  sign-in ${n}: the browser ${reached === 'form' ? "filled Hermes's form and" : 'was already signed in and'} reached Highwing's callback`)
  } finally {
    await Promise.race([browser.close().catch(() => {}), new Promise(done => setTimeout(done, QUIT_MS))])
    if (alive(pid)) process.kill(pid, 'SIGKILL')
    rmSync(join(scratch, 'browser-pid'), { force: true })
  }
}

function browseSignIns(ctx, signIn) {
  let answered = 0
  let busy = false
  const timer = setInterval(async () => {
    const pages = signInPages(ctx)
    if (busy || pages.length <= answered) return
    busy = true
    answered++
    try {
      await signIn(pages[answered - 1], answered)
    } catch (error) {
      ctx.signInFailures.push(error.message.split('\n')[0])
      log(ctx, `  sign-in ${answered} FAILED: ${error.message.split('\n')[0]}`)
    } finally {
      busy = false
    }
  }, 50)
  return () => clearInterval(timer)
}

const lightUnlessThemed = options => (options.theme || options['system-theme'] ? null : 'light')

function watchPage(ctx, page) {
  const { evidence } = ctx.launch
  page.on('console', message => {
    appendFileSync(join(evidence, 'console.log'), `${message.type()} ${message.text()}\n`)
    if (message.type() === 'error') ctx.errors.push(message.text())
  })
  page.on('pageerror', error => {
    appendFileSync(join(evidence, 'console.log'), `pageerror ${error.stack ?? error}\n`)
    ctx.errors.push(String(error.message ?? error))
  })
  page.on('dialog', dialog => {
    const opened = `${dialog.type()} ${JSON.stringify(dialog.message())}`
    ctx.dialogs.push(opened)
    log(ctx, `DIALOG ${opened}`)
    dialog.dismiss().catch(() => {})
  })
}

async function toWindow(ctx, which) {
  const pages = () => ctx.app.windows()
  const known = ctx.watched ??= new Set([ctx.main])
  if (which === 'close') {
    if (ctx.page === ctx.main) throw new Error('window close closes a window other than the main one')
    const closing = ctx.page
    await closing.close()
    if (pages().includes(closing)) throw new Error('the window is still open after window close')
    log(ctx, `  closed it, ${pages().length} window(s) left`)
    which = 'main'
  }
  let page
  if (which === 'main') page = ctx.main
  else if (which === 'new') page = pages().find(held => !known.has(held)) ?? await ctx.app.waitForEvent('window', { timeout: ctx.timeout })
  else if (/^[1-9]\d*$/.test(which)) page = pages()[Number(which) - 1]
  else throw new Error(`window takes main, new, close or a number from 1, not ${JSON.stringify(which)}`)
  if (page === undefined) throw new Error(`the app has ${pages().length} window(s), so there is no window ${which}`)
  if (!known.has(page)) {
    known.add(page)
    watchPage(ctx, page)
    if (Object.keys(ctx.launch.media).length > 0) await page.emulateMedia(ctx.launch.media)
  }
  await page.waitForLoadState('domcontentloaded')
  ctx.page = page
  ctx.mainSize ??= ctx.size
  ctx.size = page === ctx.main ? ctx.mainSize : await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  log(ctx, `  driving window ${pages().indexOf(page) + 1} of ${pages().length}, ${page.url().replace(/^.*\//, '')}, ${ctx.size.width}x${ctx.size.height}`)
}

async function launchApp(ctx) {
  const { _electron } = requireDesktop('playwright-core')
  const { executable, args, cwd, env, arg, evidence, scratch, media, options } = ctx.launch
  ctx.launched = Date.now()
  const [videoWidth, videoHeight] = (options.size ?? `${SIZE.width}x${SIZE.height}`).split('x').map(Number)
  ctx.app = await _electron.launch({
    executablePath: executable, args: arg === undefined ? args : [...args, arg], cwd, env, timeout: ctx.timeout,
    colorScheme: lightUnlessThemed(options),
    ...(options.video && { recordVideo: { dir: join(scratch, 'video'), size: { width: videoWidth, height: videoHeight } } })
  })
  ctx.pid = ctx.app.process().pid
  writeFileSync(join(scratch, 'pid'), String(ctx.pid))
  const mainLog = join(evidence, 'main.log')
  ctx.app.process().stdout?.on('data', chunk => appendFileSync(mainLog, chunk))
  ctx.app.process().stderr?.on('data', chunk => appendFileSync(mainLog, chunk))
  ctx.page = await ctx.app.firstWindow({ timeout: ctx.timeout })
  ctx.main = ctx.page
  ctx.watched = new Set([ctx.page])
  ctx.mainSize = undefined
  if (Object.keys(media).length > 0) await ctx.page.emulateMedia(media)
  watchPage(ctx, ctx.page)
  await ctx.page.waitForLoadState('domcontentloaded')
  ctx.home = ctx.page.url()
  await sizeWindow(ctx, options)
}

/** A tool the app left running holds the app's pipes open, and close() would then wait on it for ever. */
async function quitApp(ctx) {
  await Promise.race([ctx.app.close().catch(() => {}), new Promise(done => setTimeout(done, QUIT_MS))])
  if (alive(ctx.pid)) process.kill(ctx.pid, 'SIGKILL')
  if (ctx.launch.launcher) spawnSync('systemctl', ['--user', 'stop', ctx.launch.launcher.unit], { stdio: 'ignore' })
  rmSync(join(ctx.launch.scratch, 'pid'), { force: true })
}

async function run(argv) {
  ownDisplay()
  const { options, rest } = parseOptions(argv, { fixture: 'value', run: 'value', timeout: 'value', 'drop-after': 'value', models: 'value', catalog: 'value', connectors: 'value', guarded: 'value', usage: 'value', profiles: 'value', paths: 'value', 'create-warnings': 'value', 'configure-clash': 'value', 'asset-fails': 'value', images: 'value', display: 'value', titles: 'value', transcribe: 'value', 'speech-to-text': 'value', microphone: 'value', pets: 'value', cron: 'value', memory: 'value', rules: 'value', vault: 'value', backups: 'value', mcp: 'value', plugins: 'value', 'plugin-catalog': 'value', 'plugin-refusals': 'value', media: 'value', tools: 'value', toolsets: 'value', 'computer-use': 'value', 'task-models': 'value', 'list-only': 'flag', 'delete-bots': 'value', 'delete-ms': 'value', kanban: 'value', video: 'flag', 'pick-file': 'value', pick: 'value', 'menu-pick': 'value', 'attach-limit': 'value', account: 'value', bound: 'flag', 'no-bot-chat': 'flag', tree: 'flag', yolo: 'value', 'yolo-denied': 'flag', approvals: 'value', 'yolo-elsewhere-after': 'value', serve: 'value', 'fake-host': 'value', 'hold-at': 'value', 'hermes-ms': 'value', saved: 'value', 'fake-webapp': 'value', 'webapp-url': 'value', 'ssh-host': 'value', 'login-form': 'flag', keyring: 'value', 'sign-in-ms': 'value', mode: 'value', theme: 'value', 'link-previews': 'value', 'update-check': 'value', release: 'value', 'system-theme': 'value', 'forced-colors': 'flag', 'more-contrast': 'flag', 'reduced-motion': 'flag', size: 'value', 'chat-only': 'flag', 'answered-elsewhere': 'flag', 'acted-elsewhere': 'flag', 'window-makes': 'value', 'answer-here': 'value', cancel: 'value', arg: 'value', launcher: 'flag', latency: 'value', 'timed-shot': 'value', 'cpu-profile': 'flag', stretch: 'value' })
  const steps = parseSteps(rest)
  const scenario = options['fake-host']
  const webScenario = options['fake-webapp']
  const realUrl = options['webapp-url'] ? addressOf(options['webapp-url']) : null
  const byAddress = Boolean(webScenario || realUrl)
  const realSsh = options['ssh-host'] === undefined ? null : parseSshHost(options['ssh-host']) ?? fail(`--ssh-host takes an ssh destination, [user@]name, not "${options['ssh-host']}"`)
  if ([scenario, webScenario, realUrl, realSsh].filter(Boolean).length > 1) fail('--fake-host, --fake-webapp, --webapp-url and --ssh-host each name the gateway of a run. Pass one of them')
  if (!options.fixture && !scenario && !byAddress && !realSsh) fail('pass --fixture <path> to replay a recorded gateway, --fake-host <scenario> to launch against the fake Hermes machine, --fake-webapp <scenario> to launch against the fake Hermes Webapp, or --webapp-url <url> or --ssh-host <host> to reach a real one')
  if (realSsh && options.fixture) fail('--ssh-host reaches a real gateway, which plays no fixture')
  if (realSsh && options.saved) fail('--ssh-host saves its own server, one ssh way to that host')
  if (!scenario && !byAddress && options.saved) fail('--saved needs --fake-host, --fake-webapp or --webapp-url: without one the app would run the real ssh, tailscale and hermes')
  if (!scenario && options['hold-at']) fail('--hold-at needs --fake-host, because it holds one of the fake machine\'s tools')
  if (options['hermes-ms'] && (!scenario || !/^\d+$/.test(options['hermes-ms']))) fail('--hermes-ms takes a whole number of ms and needs --fake-host, whose hermes commands it slows')
  if (realUrl && options.fixture) fail('--webapp-url reaches a real gateway, which plays no fixture')
  if (options.launcher && (scenario || byAddress)) fail('--launcher needs --fixture: the fake machine and the Webapp runs give the app a PATH with no systemd-run')
  if (options.launcher && spawnSync('systemctl', ['--user', 'show', '--property=Version'], { stdio: 'ignore' }).status !== 0) fail('--launcher needs a systemd user manager, which starts the scope the app is launched from')
  if (options['login-form'] && !webScenario) fail('--login-form needs --fake-webapp, because it puts Hermes\'s password form in front of the fake')
  if (options.keyring && !KEYRINGS.includes(options.keyring)) fail(`unknown --keyring "${options.keyring}". Known: ${KEYRINGS.join(', ')}`)
  if (options.keyring && !byAddress) fail('--keyring needs --fake-webapp or --webapp-url, because only a sign-in to a gateway address is kept')
  if (options.keyring === 'test' && realUrl) fail('--keyring test seals nothing, so it never keeps the sign-in of a real gateway. Use --keyring system, or none')
  if (options['sign-in-ms'] && (!byAddress || !/^[1-9]\d*$/.test(options['sign-in-ms']))) fail('--sign-in-ms takes a number of milliseconds, and needs --fake-webapp or --webapp-url')
  const signsInOnPage = Boolean(options['login-form'] || realUrl)
  if (signsInOnPage) for (const name of USER_FILES) if (!process.env[name]) fail(`set ${name} to a file that holds it, for the sign-in page`)
  const site = options.serve ? await serve(options.serve) : null
  const release = await serveReleaseFeed(options.release ?? 'none')
  const edits = { dropAfter: options['drop-after'], models: options.models, catalog: options.catalog, connectors: options.connectors, guarded: options.guarded, usage: options.usage, profiles: options.profiles, paths: options.paths, createWarnings: options['create-warnings'], configureClash: options['configure-clash'], assetFails: options['asset-fails'], images: options.images, display: options.display, titles: options.titles, transcribe: options.transcribe, speechToText: options['speech-to-text'], pets: options.pets, cron: options.cron, memory: options.memory, vault: options.vault, backups: options.backups, mcp: options.mcp, plugins: options.plugins, pluginCatalog: options['plugin-catalog'], pluginRefusals: options['plugin-refusals'], media: options.media, tools: options.tools, toolsets: options.toolsets, computerUse: options['computer-use'], taskModels: options['task-models'], listOnly: options['list-only'], deleteBots: options['delete-bots'], deleteMs: options['delete-ms'], kanban: options.kanban, bound: options.bound, noBotChat: options['no-bot-chat'], tree: options.tree, yolo: options.yolo, yoloDenied: options['yolo-denied'], yoloElsewhereAfter: options['yolo-elsewhere-after'], approvals: options.approvals, answeredElsewhere: options['answered-elsewhere'], answerHere: options['answer-here'], cancel: options.cancel, actedElsewhere: options['acted-elsewhere'], windowMakes: options['window-makes'], origin: site?.origin, attachLimit: options['attach-limit'], account: options.account, stretch: options.stretch, rules: options.rules }
  const edited = Object.values(edits).some(Boolean)
  if (options.yolo && options.yolo !== 'on' && options.yolo !== 'off') fail(`--yolo takes on or off, not "${options.yolo}"`)
  if (options.approvals && !['manual', 'smart', 'off'].includes(options.approvals)) fail(`--approvals takes manual, smart or off, not "${options.approvals}"`)
  if (options.approvals && !options.yolo) fail('--approvals needs --yolo, because the pill that shows the mode needs the chat\'s YOLO')
  if (options['window-makes'] && !options['acted-elsewhere']) fail('--window-makes needs --acted-elsewhere, because without it the window makes every call')
  if (options['answer-here'] && !options['answered-elsewhere']) fail('--answer-here needs --answered-elsewhere, because without it the window answers every request')
  if (options.cancel && !/^[^=]+=[^=]+$/.test(options.cancel)) fail(`--cancel takes <method>=<reason>, not "${options.cancel}"`)
  if (!options.yolo && (options['yolo-denied'] || options['yolo-elsewhere-after'])) fail('--yolo-denied and --yolo-elsewhere-after need --yolo, because a Hermes with no YOLO answers neither')
  if (options.tree && !options.profiles) fail('--tree needs --profiles, because the tree lists the chats that file seeds')
  if (realSsh && edited) fail('--drop-after, --models, --profiles and the other fixture edits change the fixture a run replays. A real gateway plays none, so they do nothing with --ssh-host')
  if (realUrl && edited) fail('--drop-after, --models, --profiles and the other fixture edits change the fixture a run replays. A real gateway plays none, so they do nothing with --webapp-url')
  if ((scenario || webScenario) && Object.entries(edits).some(([edit, value]) => value && edit !== 'profiles')) fail('--drop-after, --models, --catalog, --connectors, --guarded, --usage, --paths, --create-warnings, --configure-clash, --asset-fails, --images, --display, --titles, --transcribe, --speech-to-text, --pets, --cron, --memory, --rules, --vault, --backups, --mcp, --plugins, --plugin-catalog, --plugin-refusals, --media, --tools, --toolsets, --computer-use, --task-models, --list-only, --delete-bots, --delete-ms, --kanban, --bound, --no-bot-chat, --tree, --yolo, --yolo-denied, --yolo-elsewhere-after, --approvals, --answered-elsewhere, --answer-here, --cancel, --acted-elsewhere, --serve, --attach-limit, --account and --stretch edit the fixture a --fixture run replays. They do nothing with --fake-host or --fake-webapp, which take only --profiles')
  if (options['configure-clash'] && !options.profiles) fail('--configure-clash needs --profiles: without it Hermes has no bots to rename')
  if (options['asset-fails'] && !options.profiles) fail('--asset-fails needs --profiles: without it Hermes stores no pictures')
  if (options['speech-to-text'] && !['set', 'unset'].includes(options['speech-to-text'])) fail('--speech-to-text takes set or unset')
  if (options['delete-bots'] && !['settled', 'pending'].includes(options['delete-bots'])) fail('--delete-bots takes settled or pending')
  if (options['delete-bots'] && !options.profiles) fail('--delete-bots needs --profiles: without it Hermes lists no bots to delete')
  if (options['delete-ms'] && !(options['delete-bots'] && /^\d+$/.test(options['delete-ms']))) fail('--delete-ms takes a whole number of ms, and needs --delete-bots')
  if (options['attach-limit'] && !/^[1-9]\d*$/.test(options['attach-limit'])) fail(`--attach-limit takes a number of bytes, not "${options['attach-limit']}"`)
  if (options.saved && !(options.saved in SAVED)) fail(`unknown --saved "${options.saved}". Known: ${Object.keys(SAVED).join(', ')}`)
  const savedWith = SAVED_WITH[byAddress ? 'webapp' : 'host']
  if (options.saved && !savedWith.includes(options.saved)) fail(`--saved ${options.saved} does not go with ${byAddress ? 'a gateway address' : '--fake-host'}. Known there: ${savedWith.join(', ')}`)
  if (options.mode && !MODES.includes(options.mode)) fail(`unknown --mode "${options.mode}". Known: ${MODES.join(', ')}`)
  if (options.latency !== undefined && !/^\d+$/.test(options.latency)) fail(`--latency takes a whole number of ms, not "${options.latency}"`)
  if (options.latency !== undefined && !options.fixture) fail('--latency holds the replies of the fixture a --fixture run plays, so it needs --fixture')
  if (options.stretch !== undefined && !/^[1-9]\d*$/.test(options.stretch)) fail(`--stretch takes a whole number of times slower, such as 6, not "${options.stretch}"`)
  if (options['timed-shot'] !== undefined && !/^\d+(,\d+)*$/.test(options['timed-shot'])) fail(`--timed-shot takes ms after the click, such as 30 or 30,105, not "${options['timed-shot']}"`)
  if (options.theme && !THEMES.includes(options.theme)) fail(`unknown --theme "${options.theme}". Known: ${THEMES.join(', ')}`)
  if (options['update-check'] && options['update-check'] !== 'on' && options['update-check'] !== 'off') fail(`--update-check takes on or off, not "${options['update-check']}"`)
  if (options.release !== undefined && !/^(\d+\.\d+\.\d+(-[A-Za-z][0-9A-Za-z.-]*)?|none|offline|rate-limited|unreadable)$/.test(options.release)) fail(`--release takes a version such as 0.2.0, or none, offline, rate-limited or unreadable, not "${options.release}"`)
  if (options['link-previews'] && options['link-previews'] !== 'on' && options['link-previews'] !== 'off') fail(`--link-previews takes on or off, not "${options['link-previews']}"`)
  if (options['system-theme'] && !(options['system-theme'] in COLOR_SCHEMES)) fail(`unknown --system-theme "${options['system-theme']}". Known: ${Object.keys(COLOR_SCHEMES).join(', ')}`)
  if (options['system-theme'] && options.keyring === 'system') fail('--system-theme gives the app a desktop bus of the run\'s own, which has no keyring. It does not go with --keyring system')
  if (options.size && !/^[1-9]\d*x[1-9]\d*$/.test(options.size)) fail(`--size takes <width>x<height>, not "${options.size}"`)
  if (buildIsStale()) fail('the build is missing or older than the sources. Run: highwing-verify.mjs build')
  const runId = options.run ?? `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`
  const evidence = join(EVIDENCE_ROOT, runId)
  const scratch = join(SCRATCH_ROOT, runId)
  mkdirSync(evidence, { recursive: true })
  mkdirSync(scratch, { recursive: true })
  // A real host's run keeps its chats in record.jsonl, each shot and the raw video, and its address in the ssh shim, so only this user may read them.
  if (realSsh) {
    for (const folder of [EVIDENCE_ROOT, SCRATCH_ROOT, evidence, scratch]) {
      const held = lstatSync(folder)
      if (!held.isDirectory() || held.uid !== process.getuid()) fail(`${folder} is not a folder of this user's own, so --ssh-host will not write a real host's chats there`)
    }
    for (const folder of [evidence, scratch]) chmodSync(folder, 0o700)
  }
  const given = options.fixture ? resolve(process.cwd(), options.fixture) : scenario || webScenario ? ERRAND : null
  const fixture = edited ? withEdits(given, edits, join(evidence, 'fixture-edited.jsonl')) : given
  const calls = join(evidence, 'gateway-calls.jsonl')
  rmSync(calls, { force: true })
  rmSync(join(evidence, 'timings.jsonl'), { force: true })
  const userData = join(scratch, 'user-data')
  const ctx = { app: null, page: null, evidence, fixture, calls, userData, called: [], answered: [], errors: [], timeout: Number(options.timeout ?? 15_000), opens: join(evidence, 'opens.jsonl'), notices: join(evidence, 'notices.jsonl'), tray: join(evidence, 'tray.jsonl'), menus: join(evidence, 'menus.jsonl'), notified: [], cued: [], holding: null, clipboard: null, size: SIZE, clip: null, origin: site?.origin ?? null, served: site?.served ?? null, servedLast: null, home: null, dialogs: [], secrets: new Set(), secretLabels: new Set(), exposed: [], latencyMs: Number(options.latency ?? 0), timedShots: options['timed-shot']?.split(',').map(Number) ?? [], cpuProfile: options['cpu-profile'] === true, web: null, realHost: realUrl ? new URL(realUrl).hostname : realSsh ? realSsh.replace(/^.*@/, '') : null, signInFailures: [], pid: null, places: new Map() }
  const media = { ...(options['forced-colors'] && { forcedColors: 'active' }), ...(options['more-contrast'] && { contrast: 'more' }), ...(options['reduced-motion'] && { reducedMotion: 'reduce' }) }

  const userFiles = options['login-form'] ? { usernameFile: process.env.HIGHWING_VERIFY_USER_FILE, passwordFile: process.env.HIGHWING_VERIFY_PASSWORD_FILE } : null
  ctx.web = webScenario ? await startFakeWebapp(webScenario, fixture, userFiles, scratch) : realUrl ? { url: realUrl } : null
  // The app is told the stand-in name, so its window never draws the real one. The shim below sends that name to the real host.
  const standInSsh = realSsh ? realSsh.replace(/[^@]+$/, STAND_IN_HOST) : null
  const saved = realSsh ? savedServers([{ id: 'real', name: STAND_IN_HOST, pick: 'fastest', ways: [{ kind: 'ssh', host: standInSsh }] }]) : SAVED[options.saved ?? 'none'](ctx.web?.url)
  if (scenario || byAddress || realSsh) {
    rmSync(userData, { recursive: true, force: true })
    mkdirSync(userData, { recursive: true })
    if (saved !== null) writeFileSync(join(userData, SETTINGS_FILE), saved)
    // The check of this scenario passes. The save after it fails, because its temp file cannot be opened.
    if (scenario === 'cant-save') mkdirSync(join(userData, `${SETTINGS_FILE}.tmp`))
  }
  // Snoozes outlive a run by name as the mode does, and a chat snoozed until tomorrow would start the next run hidden.
  rmSync(join(userData, SNOOZES_FILE), { force: true })
  if (options.mode) {
    mkdirSync(userData, { recursive: true })
    writeFileSync(join(userData, MODE_FILE), JSON.stringify({ version: 1, mode: options.mode }))
  }
  if (options.theme) {
    mkdirSync(userData, { recursive: true })
    writeFileSync(join(userData, THEME_FILE), JSON.stringify({ version: 1, theme: options.theme }))
  }
  if (options['update-check']) {
    mkdirSync(userData, { recursive: true })
    writeFileSync(join(userData, UPDATE_CHECK_FILE), JSON.stringify({ version: 1, updateCheck: options['update-check'] === 'on' }))
  }
  if (options['link-previews']) {
    mkdirSync(userData, { recursive: true })
    writeFileSync(join(userData, LINK_PREVIEWS_FILE), JSON.stringify({ version: 1, linkPreviews: options['link-previews'] === 'on' }))
  }
  const host = scenario ? await startFakeHost(scenario, fixture, options['hold-at'], options['hermes-ms'], scratch, calls) : null

  const noTools = byAddress ? join(scratch, 'bin') : null
  if (noTools) {
    rmSync(noTools, { recursive: true, force: true })
    mkdirSync(noTools, { recursive: true })
    const dbusSend = options.keyring === 'system' ? spawnSync('which', ['dbus-send'], { encoding: 'utf8' }).stdout.trim() : ''
    if (dbusSend !== '') symlinkSync(dbusSend, join(noTools, 'dbus-send'))
  }
  const sshShim = realSsh ? join(scratch, 'ssh-shim') : null
  if (sshShim) {
    const ssh = spawnSync('which', ['ssh'], { encoding: 'utf8' }).stdout.trim() || fail('--ssh-host needs ssh on the PATH')
    rmSync(sshShim, { recursive: true, force: true })
    mkdirSync(sshShim, { recursive: true })
    // The real destination goes back in place of the stand-in, so a Host of ~/.ssh/config keeps its User, Port and HostName.
    writeFileSync(join(sshShim, 'ssh'), `#!/bin/sh\nfor arg; do shift; if [ "$arg" = '${standInSsh}' ]; then set -- "$@" '${realSsh}'; else set -- "$@" "$arg"; fi; done\nexec '${ssh}' "$@"\n`, { mode: 0o700 })
  }
  const env = { ...process.env, ...(host ? { PATH: host.bin } : {}), ...(noTools ? { PATH: noTools } : {}), ...(sshShim ? { PATH: `${sshShim}:${process.env.PATH}` } : {}) }
  delete env.WAYLAND_DISPLAY
  delete env.ELECTRON_RENDERER_URL
  delete env.HIGHWING_FIXTURE
  delete env.HIGHWING_RECORD
  delete env.HIGHWING_FIXTURE_CALLS
  delete env.HIGHWING_FIXTURE_LATENCY_MS
  if (realSsh) env.HIGHWING_RECORD = join(evidence, 'record.jsonl')
  if (!host && !byAddress && !realSsh) Object.assign(env, { HIGHWING_FIXTURE: fixture, HIGHWING_FIXTURE_CALLS: calls, HIGHWING_FIXTURE_LATENCY_MS: String(ctx.latencyMs) })
  env.HIGHWING_RELEASE_FEED = release.url
  delete env.HIGHWING_SIGN_IN_MS
  if (options['sign-in-ms']) env.HIGHWING_SIGN_IN_MS = options['sign-in-ms']
  delete env.HIGHWING_TEST_KEYRING
  if (options.keyring === 'test') env.HIGHWING_TEST_KEYRING = '1'
  rmSync(ctx.opens, { force: true })
  env.HIGHWING_OPEN_LOG = ctx.opens
  delete env.HIGHWING_PICK_FILE
  if (options['pick-file']) env.HIGHWING_PICK_FILE = resolve(process.cwd(), options['pick-file'])
  delete env.HIGHWING_PICK_FILES
  if (options.pick) env.HIGHWING_PICK_FILES = options.pick.split(',').map(path => resolve(process.cwd(), path)).join(delimiter)
  env.HIGHWING_SAVE_DIR = join(evidence, 'saves')
  rmSync(ctx.notices, { force: true })
  env.HIGHWING_NOTIFY_LOG = ctx.notices
  rmSync(ctx.tray, { force: true })
  env.HIGHWING_TRAY_LOG = ctx.tray
  rmSync(ctx.menus, { force: true })
  env.HIGHWING_MENU_LOG = ctx.menus
  delete env.HIGHWING_MENU_PICK
  if (options['menu-pick']) env.HIGHWING_MENU_PICK = options['menu-pick']
  if (options.microphone === undefined) {
    const noAlsa = join(scratch, 'no-alsa.conf')
    writeFileSync(noAlsa, '')
    Object.assign(env, { PULSE_SERVER: 'unix:/nonexistent', PIPEWIRE_REMOTE: '/nonexistent', ALSA_CONFIG_PATH: noAlsa })
  }

  const desktopScheme = options['system-theme'] ? desktopColorScheme() : null
  ctx.bus = options['system-theme'] ? await startPrivateBus(scratch, options['system-theme'], chunk => appendFileSync(join(evidence, 'bus.log'), chunk)) : null
  if (ctx.bus) env.DBUS_SESSION_BUS_ADDRESS = ctx.bus.address
  const gateway = host ? `the fake host "${scenario}" as the whole PATH, saved connection "${options.saved ?? 'none'}"`
    : realSsh ? `the real tailscale and hermes on the PATH, one saved server with an ssh way to ${standInSsh}, which an ssh shim sends to the real host, recording the first session to record.jsonl`
    : byAddress ? `${webScenario ? `the fake Webapp "${webScenario}"${options['login-form'] ? " behind Hermes's password form" : ''}` : 'a real Webapp'} at ${ctx.web.url}, no tool on the PATH, saved connection "${options.saved ?? 'none'}", ${options.keyring ? `the ${options.keyring} keyring` : 'no keyring'}`
      : `HIGHWING_FIXTURE=${fixture}`
  log(ctx, `run ${runId}: launching on ${process.env.DISPLAY} with ${gateway}${ctx.bus ? `, a desktop bus of its own set to ${options['system-theme']}` : ''}${Object.keys(media).length > 0 ? `, emulating ${JSON.stringify(media)}` : ''}${options.arg === undefined ? '' : `, with the argument ${JSON.stringify(options.arg)}`}${options.launcher ? ', through packaging/arch/highwing.sh from a scope of its own' : ''}`)
  const executable = electronBinary() ?? fail('electron binary missing; run doctor')
  const launcher = options.launcher ? launcherFor(scratch, runId, executable) : null
  // Without the system keyring a run must not reach the desktop's own, which could ask the user to unlock it.
  const args = [...(launcher ? [] : [MAIN_JS]), '--ozone-platform=x11', '--force-device-scale-factor=1', '--disable-gpu', `--user-data-dir=${userData}`, ...(byAddress && options.keyring !== 'system' ? ['--password-store=basic'] : []),
    ...(options.microphone === undefined ? [] : ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${resolve(process.cwd(), options.microphone)}`])]
  ctx.launch = { executable: launcher?.shim ?? executable, launcher, args, arg: options.arg, cwd: REPO, env, evidence, scratch, media, options, secondPid: join(scratch, 'second-pid') }
  const stopBrowsing = ctx.web === null ? () => {} : browseSignIns(ctx, signsInOnPage ? (url, n) => signInOnPage(ctx, url, n) : async url => ctx.web.tell(`browse ${url}`))
  let failed = null
  try {
    await launchApp(ctx)
    if (site) log(ctx, `serving ${options.serve} at ${site.origin} in place of ${DEV_ORIGIN}`)
    for (const { verb, args } of steps) {
      if (!STEPS[verb].logs) log(ctx, `${verb} ${args.map(arg => JSON.stringify(arg)).join(' ')}`)
      if (verb !== 'shot' && verb !== 'wait') ctx.holding = null
      await STEPS[verb].run(ctx, ...args)
      if (options.video) await ctx.page.waitForTimeout(VIDEO_HOLD_MS)
    }
    if (ctx.dialogs.length > 0) throw new Error(`the page opened ${ctx.dialogs.length} dialog(s): ${ctx.dialogs.join(', ')}`)
    if (ctx.signInFailures.length > 0) throw new Error(`a sign-in in the browser failed: ${ctx.signInFailures.join('; ')}`)
    for (const check of ctx.called) {
      const seen = callsLike(ctx, check)
      if (seen !== check.n) throw new Error(`by the end of the run the gateway saw ${seen} ${check.method} call(s) containing ${JSON.stringify(check.expected)}, not ${check.n}`)
    }
    for (const check of ctx.answered) {
      const seen = answersLike(ctx, check)
      if (seen !== check.n) throw new Error(`by the end of the run the gateway saw ${seen} answer(s) to a ${check.method} request containing ${JSON.stringify(check.expected)}, not ${check.n}`)
    }
    for (const { title, n } of ctx.notified) {
      const seen = noticesRecorded(ctx).filter(notice => notice.title === title).length
      if (seen !== n) throw new Error(`by the end of the run main recorded ${seen} notification(s) titled "${title}", not ${n}`)
    }
    for (const { cue, n } of ctx.cued) {
      const seen = cuesRecorded(ctx, cue).length
      if (seen !== n) throw new Error(`by the end of the run main played the ${cue} cue ${seen} time(s), not ${n}`)
    }
    if (ctx.browsed !== undefined && signInPages(ctx).length !== ctx.browsed) throw new Error(`by the end of the run main had opened the gateway's sign-in page ${signInPages(ctx).length} time(s), not ${ctx.browsed}`)
    if (ctx.servedLast !== null && !samePaths(ctx.served, ctx.servedLast)) throw new Error(`by the end of the run the served folder was asked for ${JSON.stringify(sortedPaths(ctx.served))}, not ${JSON.stringify(sortedPaths(ctx.servedLast))}`)
  } catch (error) {
    failed = error
    log(ctx, `FAILED: ${error.message.split('\n')[0]}`)
    if (ctx.page) await capture(ctx, join(evidence, 'failure.png')).catch(() => {})
  } finally {
    stopBrowsing()
    if (ctx.app) await quitApp(ctx)
    // Playwright writes the video when the app closes, so it covers the last launch of a run that restarts the app.
    const video = options.video ? ctx.page?.video() : null
    if (video) {
      const saved = await Promise.race([video.saveAs(join(evidence, 'video.webm')).then(() => true, () => false), new Promise(done => setTimeout(() => done(false), QUIT_MS))])
      log(ctx, saved ? `video saved as ${join(evidence, 'video.webm')}` : 'the video could not be saved')
      if (!saved && !failed) failed = new Error('--video was asked for and the video could not be saved')
    }
    site?.server.close()
    await release.close()
    if (host) {
      const deadline = Date.now() + QUIT_MS
      while (toolsRunning(host.bin).length > 0 && Date.now() < deadline) await new Promise(done => setTimeout(done, 50))
      const left = toolsRunning(host.bin)
      if (left.length > 0 && !failed) {
        failed = new Error(`the app quit and left ${left.length} ssh, tailscale or hermes process(es) running: pid ${left.join(', ')}`)
        log(ctx, `FAILED: ${failed.message}`)
      }
      host.child.removeAllListeners('exit')
      const exited = new Promise(done => host.child.once('exit', () => done(true)))
      host.child.kill('SIGTERM')
      if (!(await Promise.race([exited, new Promise(done => setTimeout(() => done(false), QUIT_MS))]))) host.child.kill('SIGKILL')
      if (existsSync(host.bin) && !failed) {
        failed = new Error(`the fake host was stopped and left its bin folder ${host.bin}`)
        log(ctx, `FAILED: ${failed.message}`)
      }
      removeFakeHostBin(scratch)
      rmSync(join(scratch, 'host-pid'), { force: true })
    }
  }
  if (ctx.bus) {
    await stopPrivateBus(ctx.bus, scratch)
    const after = desktopColorScheme()
    if (after !== desktopScheme && !failed) {
      failed = new Error(`the desktop's own color-scheme was ${desktopScheme} before the run and is ${after} after it`)
      log(ctx, `FAILED: ${failed.message}`)
    }
  }
  writeFileSync(join(evidence, 'release.log'), release.asked.map(({ path, accept }) => `${path} accept=${accept}\n`).join(''))
  if (site) writeFileSync(join(evidence, 'served.log'), site.served.map(path => `${path}\n`).join(''))
  const tokens = ctx.web?.secrets ? await ctx.web.secrets() : []
  if (ctx.web?.child) {
    ctx.web.child.removeAllListeners('exit')
    ctx.web.child.kill()
    rmSync(join(scratch, 'host-pid'), { force: true })
  }
  if (ctx.realHost !== null) {
    // Only the helper's own text: rewriting a chance match in a video's or a saved archive's bytes would break it.
    for (const path of filesUnder(evidence).filter(file => /\.(log|txt|jsonl|json|md)$/.test(file) && basename(file) !== 'record.jsonl')) {
      const text = readFileSync(path, 'utf8')
      const rewritten = aliased(ctx, text)
      if (rewritten !== text) writeFileSync(path, rewritten)
    }
  }
  const leaks = leaked(ctx, tokens)
  if (leaks.length > 0 && !failed) {
    failed = new Error(`a typed password, or a token the fake Webapp made, is in ${leaks.join(', ')}`)
    log(ctx, `FAILED: ${failed.message}`)
  }
  if (byAddress && !options.keyring && existsSync(join(userData, SIGN_INS_FILE)) && !failed) {
    failed = new Error(`the app wrote ${SIGN_INS_FILE} on a run with no keyring`)
    log(ctx, `FAILED: ${failed.message}`)
  }
  log(ctx, `${failed ? 'FAIL' : 'PASS'} evidence in ${evidence}${tokens.length > 0 ? `, and none of the fake Webapp's ${tokens.length} tokens, codes and tickets is written out in it or in the app's files` : ''}`)
  process.exit(failed ? 1 : 0)
}

const REFERENCES = {
  'tool-running': 'tool-running-C.png',
  approval: 'approval-C.png',
  settled: 'settled-C.png',
  'settled-expanded': 'settled-C-expanded.png',
  'bots-approved': 'bots-sidebar.png'
}

function compare(argv) {
  const [runId] = argv
  if (!runId) fail('compare <run>')
  const evidence = join(EVIDENCE_ROOT, runId)
  const shots = Object.keys(REFERENCES).filter(name => existsSync(join(evidence, `${name}.png`)))
  if (shots.length === 0) fail(`no shot in ${evidence} is named ${Object.keys(REFERENCES).join(', ')}`)
  for (const name of shots) {
    const out = join(evidence, `compare-${name}.png`)
    const result = spawnSync('magick', [join(REFERENCE, REFERENCES[name]), join(evidence, `${name}.png`), '+append', out], { stdio: 'inherit' })
    if (result.status !== 0) fail(`magick failed for ${name}`)
    console.log(out)
  }
}

/** Removes the bin folder the run's fake host recorded. The host removes it itself on SIGTERM, but not when it is killed outright. */
function removeFakeHostBin(scratch) {
  const record = join(scratch, 'host-bin')
  if (!existsSync(record)) return
  const bin = readFileSync(record, 'utf8')
  if (dirname(bin) === tmpdir() && basename(bin).startsWith('highwing-fake-host-')) rmSync(bin, { recursive: true, force: true })
  rmSync(record, { force: true })
}

function cleanup(argv) {
  const { options } = parseOptions(argv, { run: 'value', all: 'flag' })
  if (!options.run && !options.all) fail('cleanup --run <run> or cleanup --all')
  const targets = options.all ? (existsSync(SCRATCH_ROOT) ? readdirSync(SCRATCH_ROOT) : []) : [options.run]
  for (const runId of targets) {
    const scratch = join(SCRATCH_ROOT, runId)
    for (const pidFile of [join(scratch, 'pid'), join(scratch, 'host-pid'), join(scratch, 'second-pid'), join(scratch, 'browser-pid'), join(scratch, 'bus-pid')]) {
      if (!existsSync(pidFile)) continue
      const pid = Number(readFileSync(pidFile, 'utf8'))
      if (alive(pid)) process.kill(pid, 'SIGKILL')
      console.log(`stopped ${runId} pid ${pid}`)
    }
    removeFakeHostBin(scratch)
    if (!resolve(scratch).startsWith(`${SCRATCH_ROOT}/`)) fail(`refusing to remove ${scratch}`)
    rmSync(scratch, { recursive: true, force: true })
    if (resolve(PACKAGED_ROOT, runId).startsWith(`${PACKAGED_ROOT}/`)) rmSync(join(PACKAGED_ROOT, runId), { recursive: true, force: true })
    console.log(`removed ${scratch}`)
  }
}

function underXvfb(argv) {
  const firstDisplay = String(100 + (process.pid % 800))
  const child = spawn('xvfb-run', ['-n', firstDisplay, '-a', '-s', '-screen 0 1600x1200x24', process.execPath, fileURLToPath(import.meta.url), ...argv], {
    stdio: 'inherit', env: { ...process.env, HIGHWING_VERIFY_XVFB: '1' }
  })
  child.on('exit', code => process.exit(code ?? 1))
}

const [command, ...argv] = process.argv.slice(2)
const COMMANDS = {
  doctor,
  build,
  run: () => (process.env.HIGHWING_VERIFY_XVFB === '1' ? run(argv) : underXvfb(['run', ...argv])),
  compare: () => compare(argv),
  cleanup: () => cleanup(argv)
}
;(COMMANDS[command] ?? (() => fail(`usage: highwing-verify.mjs <${Object.keys(COMMANDS).join('|')}> ...`)))()
