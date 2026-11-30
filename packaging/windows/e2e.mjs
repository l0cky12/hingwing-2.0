// Builds two Windows installers, installs the older one, and proves the install, the highwing:// link,
// the self-update to the newer one and the uninstall on this machine. Run from a Windows runner:
//
//   node packaging/windows/e2e.mjs
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const MANIFEST = join(ROOT, 'apps/desktop/package.json')
const CONFIG = join(ROOT, 'packaging/windows/electron-builder.yml')
const DIST = join(ROOT, 'packaging/windows/dist')
const OUT = join(ROOT, 'packaging/windows/e2e')
const PORT = 47443
const FEED = `http://127.0.0.1:${PORT}/`
const LINK = 'highwing://chat/e2e-windows'
const { _electron } = createRequire(MANIFEST)('playwright-core')

const { LOCALAPPDATA, APPDATA, ProgramFiles } = process.env
const PROGRAMS = join(LOCALAPPDATA, 'Programs')
const SHORTCUT = join(APPDATA, 'Microsoft/Windows/Start Menu/Programs/Highwing.lnk')
const PENDING = join(LOCALAPPDATA, 'highwing-updater/pending')

const proved = (value, message) => {
  assert.ok(value, message)
  console.log(`ok: ${message}`)
}
const provedEqual = (actual, expected, message) => {
  assert.equal(actual, expected, message)
  console.log(`ok: ${message} (${actual})`)
}

function run(command, args) {
  console.log(`> ${command} ${args.join(' ')}`)
  const { status, error } = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', shell: command === 'pnpm' })
  assert.equal(error, undefined, `${command} started`)
  assert.equal(status, 0, `${command} ${args.join(' ')} exited 0`)
}

const ps = script => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim()
const psJson = script => {
  const out = ps(`& { ${script} } | ConvertTo-Json -Compress`)
  return out === '' ? null : JSON.parse(out)
}

const uninstallEntry = () => psJson(
  "Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object DisplayName -eq 'Highwing' | Select-Object DisplayVersion, QuietUninstallString"
)
const machineEntry = () => psJson(
  "Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object DisplayName -eq 'Highwing' | Select-Object DisplayName"
)
const scheme = () => psJson(
  "if (Test-Path 'HKCU:\\Software\\Classes\\highwing') { [pscustomobject]@{ urlProtocol = (Get-ItemProperty 'HKCU:\\Software\\Classes\\highwing').PSObject.Properties.Name -contains 'URL Protocol'; command = (Get-ItemProperty 'HKCU:\\Software\\Classes\\highwing\\shell\\open\\command').'(default)' } }"
)
const shortcutTarget = () => ps(`(New-Object -ComObject WScript.Shell).CreateShortcut('${SHORTCUT}').TargetPath`)
// Windows version resources have four parts, so 0.1.0 is stored as 0.1.0.0.
const exeVersion = exe => ps(`(Get-Item '${exe}').VersionInfo.ProductVersion`).split('.').slice(0, 3).join('.')
const mainProcesses = () => [psJson(
  "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'Highwing.exe' -and $_.CommandLine -notmatch '--type=' } | Select-Object ProcessId, CommandLine"
) ?? []].flat()

const within = (promise, ms, message) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out: ${message}`)), ms))])

async function until(check, message, timeoutMs = 180_000) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    assert.ok(Date.now() < end, `timed out: ${message}`)
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
}

function build(version, name) {
  const output = join(DIST, name)
  const config = join(DIST, `${name}.json`)
  mkdirSync(DIST, { recursive: true })
  writeFileSync(config, JSON.stringify({ extends: CONFIG, directories: { output }, publish: [{ provider: 'generic', url: FEED }] }))
  run('pnpm', ['--filter', '@highwing/desktop', 'build'])
  run('node', ['scripts/package-linux.mjs', 'packaging/windows/app', '--version', version])
  run('pnpm', ['exec', 'electron-builder', '--win', '--publish', 'never', '--config', config])
  const setup = join(output, `Highwing-Setup-${version}.exe`)
  proved(existsSync(setup), `built ${relative(ROOT, setup)}`)
  copyFileSync(setup, join(OUT, basename(setup)))
  return { setup, output }
}

function serve(dir, log) {
  const server = createServer((request, response) => {
    const file = join(dir, basename(decodeURIComponent(new URL(request.url, FEED).pathname)))
    const found = existsSync(file) && statSync(file).isFile()
    log.push(`${request.method} ${request.url} ${found ? 200 : 404}`)
    if (!found) return void response.writeHead(404).end()
    response.writeHead(200, { 'content-length': statSync(file).size })
    createReadStream(file).pipe(response)
  })
  return new Promise(resolve => server.listen(PORT, '127.0.0.1', () => resolve(server)))
}

async function launch(exe, logName) {
  const app = await _electron.launch({ executablePath: exe, timeout: 60_000 })
  const log = []
  app.process().stdout?.on('data', chunk => log.push(String(chunk)))
  app.process().stderr?.on('data', chunk => log.push(String(chunk)))
  const page = await app.firstWindow({ timeout: 60_000 })
  await page.locator('#root > :not([hidden])').first().waitFor({ timeout: 60_000 })
  const save = () => writeFileSync(join(OUT, logName), log.join(''))
  return { app, page, log, save }
}

async function quitByClosingWindow({ app, page, save }) {
  const exited = new Promise(resolve => app.process().once('exit', resolve))
  await (await app.browserWindow(page)).evaluate(window => window.close())
  await within(exited, 60_000, 'the app quit after its window closed')
  save()
}

function nextPatch(version) {
  const [major, minor, patch] = version.split('.').map(Number)
  return `${major}.${minor}.${patch + 1}`
}

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })
const manifestText = readFileSync(MANIFEST, 'utf8')
const A = JSON.parse(manifestText).version
const B = nextPatch(A)
let a
let b
try {
  a = build(A, 'a')
  writeFileSync(MANIFEST, manifestText.replace(`"version": "${A}"`, `"version": "${B}"`))
  b = build(B, 'b')
} finally {
  writeFileSync(MANIFEST, manifestText)
}

run(a.setup, ['/S'])
const installed = uninstallEntry()
proved(installed !== null, 'the installer wrote an uninstall entry under HKCU')
provedEqual(installed.DisplayVersion, A, 'the HKCU uninstall entry has the installed version')
const uninstaller = /^"([^"]+)"/.exec(installed.QuietUninstallString)?.[1]
proved(uninstaller !== undefined && existsSync(uninstaller), `the uninstall entry names an uninstaller that exists (${uninstaller})`)
const installDir = dirname(uninstaller)
proved(installDir.toLowerCase().startsWith(`${resolve(PROGRAMS).toLowerCase()}${sep}`), `the app is installed per user under ${PROGRAMS} (${installDir})`)
proved(!installDir.toLowerCase().startsWith(resolve(ProgramFiles).toLowerCase()), 'the app is not under Program Files')
proved(machineEntry() === null, 'nothing was registered for all users under HKLM')
const exe = join(installDir, 'Highwing.exe')
proved(existsSync(exe), `${exe} exists`)
provedEqual(exeVersion(exe), A, 'the installed exe reports the installed version')
proved(existsSync(SHORTCUT), `the Start menu shortcut exists at ${SHORTCUT}`)
provedEqual(resolve(shortcutTarget()).toLowerCase(), exe.toLowerCase(), 'the Start menu shortcut opens the installed exe')
const registered = scheme()
proved(registered?.urlProtocol === true, 'HKCU\\Software\\Classes\\highwing is registered as a URL Protocol')
provedEqual(registered.command, `"${exe}" "%1"`, 'highwing:// links open the installed exe')

const first = await launch(exe, 'windows-installed.log')
proved(await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isVisible())), `the installed app showed its window while its update feed at ${FEED} was not serving`)
await first.page.screenshot({ path: join(OUT, 'windows-installed.png') })
provedEqual(await first.app.evaluate(({ app }) => app.getVersion()), A, 'the running app reports the installed version')
provedEqual(mainProcesses().length, 1, 'one Highwing main process runs before the link opens')
const routed = first.app.evaluate(({ app }) => new Promise(resolve => app.once('second-instance', (_event, argv) => resolve(argv))))
ps(`Start-Process '${LINK}'`)
const argv = await within(routed, 30_000, 'the running instance got the link')
proved(argv.includes(LINK), `Windows opened ${LINK} with the installed exe, which handed it to the running instance`)
await until(() => mainProcesses().length === 1, 'the second Highwing process exited after handing over the link', 30_000)
console.log('ok: the second Highwing process exited, so one instance still runs')
const focused = await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isFocused()))
console.log(`info: a Highwing window ${focused ? 'has' : 'does not have'} focus after the link`)
await quitByClosingWindow(first)

const requests = []
const server = await serve(b.output, requests)
try {
  const updating = await launch(exe, 'windows-update.log')
  const info = await until(() => existsSync(join(PENDING, 'update-info.json')) && JSON.parse(readFileSync(join(PENDING, 'update-info.json'), 'utf8')), 'the update downloaded')
  provedEqual(info.fileName, `Highwing-Setup-${B}.exe`, `the app downloaded the ${B} installer from ${FEED} into ${PENDING}`)
  proved(requests.some(line => line.startsWith(`GET /Highwing-Setup-${B}.exe `) && line.endsWith(' 200')), 'the download came from the local feed')
  await new Promise(resolve => setTimeout(resolve, 2000))
  await quitByClosingWindow(updating)
  await until(() => uninstallEntry()?.DisplayVersion === B, `the update to ${B} installed after the app quit`)
  provedEqual(uninstallEntry().DisplayVersion, B, 'after quitting, the HKCU uninstall entry has the updated version')
  provedEqual(exeVersion(exe), B, 'after quitting, the installed exe reports the updated version')
  provedEqual(scheme()?.command, `"${exe}" "%1"`, 'the update kept the highwing:// link registered')
  proved(existsSync(SHORTCUT), 'the update kept the Start menu shortcut')
} finally {
  writeFileSync(join(OUT, 'feed-requests.log'), `${requests.join('\n')}\n`)
  server.close()
}

provedEqual(mainProcesses().length, 0, 'the update did not start the app by itself')
const updated = await launch(exe, 'windows-updated.log')
provedEqual(await updated.app.evaluate(({ app }) => app.getVersion()), B, 'the updated app runs and reports the updated version')
await updated.page.screenshot({ path: join(OUT, 'windows-updated.png') })
await quitByClosingWindow(updated)

const { QuietUninstallString } = uninstallEntry()
console.log(`> ${QuietUninstallString}`)
execFileSync('cmd', ['/d', '/s', '/c', `"${QuietUninstallString}"`], { stdio: 'inherit', windowsVerbatimArguments: true })
await until(() => uninstallEntry() === null, 'the uninstaller removed the HKCU uninstall entry')
console.log('ok: the uninstaller removed the HKCU uninstall entry')
proved(!existsSync(installDir), `the uninstaller removed ${installDir}`)
proved(!existsSync(SHORTCUT), 'the uninstaller removed the Start menu shortcut')
proved(scheme() === null, 'the uninstaller removed the highwing:// registration')
console.log(`info: ${join(APPDATA, 'Highwing')} ${existsSync(join(APPDATA, 'Highwing')) ? 'is kept' : 'is gone'}, ${join(LOCALAPPDATA, 'highwing-updater')} ${existsSync(join(LOCALAPPDATA, 'highwing-updater')) ? 'is kept' : 'is gone'}`)
