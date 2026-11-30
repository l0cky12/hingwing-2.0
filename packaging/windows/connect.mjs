// The installed app against the fake Hermes machine and the fake Hermes Webapp: it goes live over Tailscale and over ssh,
// opens the chat a highwing://chat/ link names, and keeps a sign-in through a restart.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { proved, provedEqual } from './proof.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const ERRAND = join(ROOT, 'fixtures/errand.jsonl')
const BOTS = join(ROOT, 'fixtures/profiles/chats.json')
const FAKE_HOST = 'hermes-host.example-tailnet.ts.net'
const FAKE_LAN_HOST = '192.168.1.20'
const REQUEST = readFileSync(ERRAND, 'utf8').split('\n').slice(1).filter(Boolean).map(line => JSON.parse(line)).find(step => step.await === 'prompt.submit').params.text
const REPLY = 'removed the'
const WARM_LINK = { link: 'highwing://chat/local-0103', title: 'Clean up Downloads', reply: 'Moved forty installers to the trash and kept your photos.' }
const COLD_LINK = { link: 'highwing://chat/local-0102', title: 'Sort the invoices', reply: 'Sorted fourteen invoices by due date; the oldest is due Friday.' }
const SYSTEM = process.platform === 'win32' ? [join(process.env.SystemRoot, 'System32')] : []
const PATIENT = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }
const WAIT_MS = 60_000

const scratch = name => mkdtempSync(join(tmpdir(), `highwing-e2e-${name}-`))
const fresh = name => {
  const dir = scratch(name)
  return { dir, args: [`--user-data-dir=${dir}`] }
}
const same = (a, b) => realpathSync.native(a).toLowerCase() === realpathSync.native(b).toLowerCase()

/** The app's environment with `bin` and the system folder as its whole PATH, so it can start no real ssh, tailscale or hermes. */
function onlyTools(bin, extra = {}) {
  const real = ['ssh', 'tailscale', 'hermes'].flatMap(tool => SYSTEM.flatMap(dir => ['.exe', '.cmd', '.bat'].map(ext => join(dir, tool + ext)))).filter(existsSync)
  proved(real.length === 0, `no real ssh, tailscale or hermes is in ${[bin, ...SYSTEM].join(delimiter)}, the app's whole PATH`)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH' && !key.startsWith('HIGHWING_')))
  return { ...env, PATH: [bin, ...SYSTEM].join(delimiter), ...extra }
}

let current = null

/**
 * Runs one of the repo's fake Hermes scripts, hands `body` the JSON line it prints once it serves, and stops it after.
 * A failed step leaves the window and the app's log in `out` while the fake still serves.
 */
async function withFake(out, [script, ...args], env, body) {
  const child = spawn(process.execPath, ['--import', 'tsx', join('scripts', script), ...args], { cwd: ROOT, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } })
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const next = async () => {
      const { value, done } = await lines.next()
      proved(!done, `${script} answered`)
      return JSON.parse(value)
    }
    return await body({ ...(await next()), next, tell: order => void child.stdin.write(`${order}\n`) })
  } catch (error) {
    await current?.page.screenshot({ path: join(out, 'windows-failed.png') }).catch(() => {})
    current?.save()
    throw error
  } finally {
    child.kill()
  }
}

async function start(launch, logName, profile, env, extra = []) {
  const run = (current = await launch(logName, { args: [...profile.args, ...extra], env }))
  proved(same(await run.app.evaluate(({ app }) => app.getPath('userData')), profile.dir), `the app keeps its data in ${profile.dir}`)
  return run
}

const shows = (locator, timeout = WAIT_MS) => locator.first().waitFor({ timeout }).then(() => true, () => false)
const sendable = page => page.getByRole('button', { name: 'Send', exact: true, disabled: false })
const intro = page => page.getByRole('region', { name: 'Intro', exact: true })
const connectButton = page => page.getByRole('button', { name: 'Connect', exact: true, disabled: false })
const chatHeading = (page, title) => page.getByRole('heading', { name: new RegExp(`^Hermes Research · ${title}`) })
const said = (page, text) => page.locator('#scroll').getByText(text)

/** Another chat's approval shows as a toast over the open one. */
async function closeToasts(page) {
  const close = page.getByRole('button', { name: 'Close notification', exact: true })
  while (await close.count() > 0) await close.first().click()
}

async function playErrand(page, place) {
  await page.getByLabel('Message Hermes', { exact: true }).fill(REQUEST)
  await sendable(page).click()
  const approve = page.getByRole('group', { name: 'Run this command?' }).getByRole('button', { name: 'Run once', exact: true, disabled: false })
  proved(await shows(approve), `the request reached Hermes ${place}, and its approval card came back`)
  await approve.click()
  proved(await shows(said(page, REPLY)), `the approval went back ${place}, and Hermes's last reply shows in the chat`)
  await page.getByText('Hermes is working.', { exact: false }).waitFor({ state: 'hidden', timeout: WAIT_MS })
}

const overTailscale = ({ launch, quit, out }) => withFake(out, ['fake-host.ts', 'ok', ERRAND], { HIGHWING_FIXTURE_CALLS: join(out, 'gateway-calls-tailscale.jsonl') }, async host => {
  const profile = fresh('tailscale')
  writeFileSync(join(profile.dir, 'connection.json'), JSON.stringify({ version: 1, target: { kind: 'remote', host: FAKE_HOST } }))
  const run = await start(launch, 'windows-tailscale.log', profile, onlyTools(host.bin))
  proved(await shows(sendable(run.page)), `the saved Tailscale machine ${FAKE_HOST} went live at launch, through the fake ssh's tunnel, the only way to the fake gateway`)
  proved(await shows(run.page.getByText('on hermes-host', { exact: false })), 'the window says it is on hermes-host')
  await playErrand(run.page, `on ${FAKE_HOST}`)
  await run.page.screenshot({ path: join(out, 'windows-tailscale.png') })
  await quit(run)
})

const overSsh = ({ launch, quit, out }) => withFake(out, ['fake-host.ts', 'ok', ERRAND], { HIGHWING_FIXTURE_CALLS: join(out, 'gateway-calls-ssh.jsonl') }, async host => {
  const profile = fresh('ssh')
  const run = await start(launch, 'windows-ssh.log', profile, onlyTools(host.bin))
  proved(await shows(connectButton(run.page)), 'a first run opens on the setup screen')
  await run.page.getByLabel('SSH destination', { exact: true }).fill(FAKE_LAN_HOST)
  await connectButton(run.page).click()
  proved(await shows(intro(run.page)), `the setup check reached Hermes at ${FAKE_LAN_HOST}, which Tailscale does not list, with ssh alone`)
  const saved = JSON.parse(readFileSync(join(profile.dir, 'connection.json'), 'utf8'))
  provedEqual(JSON.stringify(saved.servers.flatMap(server => server.ways)), JSON.stringify([{ kind: 'ssh', host: FAKE_LAN_HOST }]), 'the check saved one ssh way in connection.json')
  await run.page.getByRole('button', { name: 'Skip', exact: true }).click()
  proved(await shows(sendable(run.page)), `the chat went live over ssh to ${FAKE_LAN_HOST}`)
  proved(await shows(run.page.getByText(`on ${FAKE_LAN_HOST}`, { exact: false })), `the window says it is on ${FAKE_LAN_HOST}`)
  await playErrand(run.page, `at ${FAKE_LAN_HOST} over ssh`)
  await run.page.screenshot({ path: join(out, 'windows-ssh.png') })
  await quit(run)
})

/** The errand fixture with the bots of `fixtures/profiles/chats.json`, whose Research bot has three chats, as verify's `--profiles` writes it. */
function withBots() {
  const file = join(scratch('fixture'), 'errand-bots.jsonl')
  const [head, ...steps] = readFileSync(ERRAND, 'utf8').split('\n')
  const { chats, projects, ...reply } = JSON.parse(readFileSync(BOTS, 'utf8'))
  writeFileSync(file, [JSON.stringify({ ...JSON.parse(head), profiles: reply, chats, projects }), ...steps].join('\n'))
  return file
}

/** `home` is the data folder a link's own launch uses, since the shell starts the app with nothing but the link. */
const chatLinks = ({ launch, quit, openLink, home, out }) => withFake(out, ['fake-host.ts', 'ok', withBots()], { HIGHWING_FIXTURE_CALLS: join(out, 'gateway-calls-link.jsonl') }, async host => {
  rmSync(home.dir, PATIENT)
  mkdirSync(home.dir, { recursive: true })
  writeFileSync(join(home.dir, 'connection.json'), JSON.stringify({ version: 1, target: { kind: 'remote', host: FAKE_HOST } }))
  writeFileSync(join(home.dir, 'mode.json'), JSON.stringify({ version: 1, mode: 'chats' }))
  const env = onlyTools(host.bin)
  const warm = await start(launch, 'windows-link.log', home, env)
  proved(await shows(sendable(warm.page)), 'the app went live on the fake machine before the link')
  proved(await shows(warm.page.locator('aside[data-state="listed"], .bot-pick[data-state="listed"]')), "the fake Hermes's bots are listed")
  provedEqual(await chatHeading(warm.page, WARM_LINK.title).count(), 0, `before the link, Research's "${WARM_LINK.title}" chat is not open`)
  openLink(WARM_LINK.link)
  proved(await shows(chatHeading(warm.page, WARM_LINK.title)), `${WARM_LINK.link}, opened through the shell, opened Research's "${WARM_LINK.title}" chat in the running window`)
  proved(await shows(said(warm.page, WARM_LINK.reply)), `the window shows that chat's reply, "${WARM_LINK.reply}"`)
  await closeToasts(warm.page)
  await warm.page.screenshot({ path: join(out, 'windows-link.png') })
  await quit(warm)

  const cold = await start(launch, 'windows-link-cold.log', home, env, [COLD_LINK.link])
  proved(await shows(chatHeading(cold.page, COLD_LINK.title)), `a launch given ${COLD_LINK.link}, as the shell starts the app for a link, opened Research's "${COLD_LINK.title}" chat`)
  proved(await shows(said(cold.page, COLD_LINK.reply)), `the window shows that chat's reply, "${COLD_LINK.reply}"`)
  await closeToasts(cold.page)
  await cold.page.screenshot({ path: join(out, 'windows-link-cold.png') })
  await quit(cold)
  rmSync(home.dir, PATIENT)
})

/** Each sign-in page main asked the browser for, from the open log. */
const signInPages = (opens, url) =>
  !existsSync(opens) ? [] : readFileSync(opens, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line))
    .filter(call => call.action === 'browse' && call.url.startsWith(`${url}/auth/native/authorize?`)).map(call => call.url)

/** Stands in for the browser: the fake Webapp's user follows each sign-in page main asks for. */
function followSignIns(opens, web) {
  let followed = 0
  const timer = setInterval(() => {
    for (const page of signInPages(opens, web.url).slice(followed)) {
      followed++
      web.tell(`browse ${page}`)
    }
  }, 100)
  return () => clearInterval(timer)
}

const signInKept = ({ launch, quit, out }) => withFake(out, ['fake-webapp.ts', 'ok', ERRAND], {}, async web => {
  const profile = fresh('sign-in')
  const opens = join(scratch('opens'), 'opens.jsonl')
  const env = onlyTools(scratch('no-tools'), { HIGHWING_OPEN_LOG: opens })
  const stopFollowing = followSignIns(opens, web)
  try {
    const first = await start(launch, 'windows-sign-in.log', profile, env)
    proved(await shows(connectButton(first.page)), 'a first run opens on the setup screen')
    await first.page.getByRole('radio', { name: 'Web', exact: true }).click()
    await first.page.getByLabel('Gateway address', { exact: true }).fill(web.url)
    await connectButton(first.page).click()
    proved(await shows(intro(first.page)), `the check signed in to the fake Webapp at ${web.url} and saved the connection`)
    provedEqual(signInPages(opens, web.url).length, 1, 'the app asked the browser for the sign-in page once')
    await first.page.getByRole('button', { name: 'Skip', exact: true }).click()
    proved(await shows(sendable(first.page)), 'the chat went live on the gateway address')

    const file = join(profile.dir, 'sign-ins.json')
    proved(existsSync(file), `the sign-in was kept in ${file}`)
    const text = readFileSync(file, 'utf8')
    const sealed = Object.values(JSON.parse(text).signIns).map(value => Buffer.from(value, 'base64'))
    provedEqual(sealed.length, 1, 'sign-ins.json holds one sign-in')
    web.tell('secrets')
    const { secrets } = await web.next()
    proved(secrets.length > 0 && secrets.every(secret => !text.includes(secret) && !sealed[0].toString('latin1').includes(secret)), `sign-ins.json holds none of the ${secrets.length} tokens the fake Webapp made, as text or as its decoded bytes`)
    provedEqual(sealed[0].subarray(0, 3).toString('latin1'), 'v10', 'the kept sign-in is sealed with the key Chromium keeps under DPAPI')
    await quit(first)

    const again = await start(launch, 'windows-signed-in-after-restart.log', profile, env)
    proved(await shows(sendable(again.page)), 'after a restart the app went live on the gateway address with the kept sign-in')
    provedEqual(signInPages(opens, web.url).length, 1, 'the restart asked the browser for no new sign-in page')
    await again.page.screenshot({ path: join(out, 'windows-signed-in-after-restart.png') })
    await quit(again)
  } finally {
    stopFollowing()
  }
})

/**
 * `launch(logName, { args, env })` starts the app, `quit(run)` closes its window and waits for it to exit, and
 * `openLink(link)` hands a link to the desktop as a click in another app would.
 */
export async function proveConnections(app) {
  await overTailscale(app)
  await overSsh(app)
  await chatLinks(app)
  await signInKept(app)
}
