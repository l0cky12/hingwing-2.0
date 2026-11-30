// Sets or checks Highwing's version. The desktop app's package.json and the Arch PKGBUILD both carry it.
//
//   node scripts/version.mjs set <x.y.z[-pre]>   writes both files and resets pkgrel to 1
//   node scripts/version.mjs check [--tag <tag>] fails when the files disagree, or when the tag is not v<version>
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const MANIFEST = 'apps/desktop/package.json'
const PKGBUILD = 'packaging/arch/PKGBUILD'

// A prerelease starts with a letter, so the pacman version can drop the hyphen. vercmp orders 0.2.0rc.1 below 0.2.0,
// but puts 0.2.0_rc.1 and 0.2.0.rc.1 above it.
// No leading zeroes: vercmp and the app read 0.2.00 as 0.2.0, so it would never reach anyone on 0.2.0.
const NUMBER = '(?:0|[1-9]\\d*)'
const PART = `(?:${NUMBER}|\\d*[a-z][0-9a-z]*)`
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-[a-z][0-9a-z]*(?:\\.${PART})*)?$`)

// The app reads each of major, minor and patch as a safe integer, and refuses a version that has a bigger one.
export const isVersion = version => VERSION.test(version) && version.split(/[.-]/, 3).every(part => Number.isSafeInteger(Number(part)))

export const pkgverOf = version => version.replace('-', '')

const PKGVER_LINE = /^pkgver=(.*)$/m
const PKGREL_LINE = /^pkgrel=(.*)$/m

export function readVersions(root) {
  const manifest = JSON.parse(readFileSync(join(root, MANIFEST), 'utf8'))
  const pkgbuild = readFileSync(join(root, PKGBUILD), 'utf8')
  return { version: manifest.version, pkgver: pkgbuild.match(PKGVER_LINE)?.[1] ?? null }
}

export function problemsOf({ version, pkgver }, tag) {
  if (!isVersion(version)) return [`${MANIFEST} has version "${version}", which is not x.y.z or x.y.z-pre with a prerelease that starts with a letter.`]
  const problems = []
  if (pkgver !== pkgverOf(version)) problems.push(`${PKGBUILD} has pkgver=${pkgver} but ${MANIFEST} has version ${version}, so pkgver must be ${pkgverOf(version)}. Run "node scripts/version.mjs set ${version}".`)
  if (tag !== undefined && tag !== `v${version}`) problems.push(`The tag is ${tag} but the version is ${version}, so the tag must be v${version}.`)
  return problems
}

export function setVersion(root, version) {
  if (!isVersion(version)) throw new Error(`"${version}" is not x.y.z or x.y.z-pre with a prerelease that starts with a letter.`)
  const manifestPath = join(root, MANIFEST)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`)
  const pkgbuildPath = join(root, PKGBUILD)
  const pkgbuild = readFileSync(pkgbuildPath, 'utf8')
  writeFileSync(pkgbuildPath, pkgbuild.replace(PKGVER_LINE, `pkgver=${pkgverOf(version)}`).replace(PKGREL_LINE, 'pkgrel=1'))
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { tag: { type: 'string' }, root: { type: 'string', default: '.' } } })
  const [command, version] = positionals
  const root = resolve(values.root)
  if (command === 'set' && version !== undefined) {
    try {
      setVersion(root, version)
    } catch (error) {
      console.error(`version: ${error.message}`)
      process.exit(1)
    }
    console.log(`version: set ${version} (pkgver ${pkgverOf(version)})`)
  } else if (command === 'check') {
    const versions = readVersions(root)
    const problems = problemsOf(versions, values.tag)
    for (const problem of problems) console.error(`version: ${problem}`)
    if (problems.length > 0) process.exit(1)
    console.log(`version: ${versions.version} (pkgver ${versions.pkgver})`)
  } else {
    console.error('usage: version.mjs set <x.y.z[-pre]> | version.mjs check [--tag <tag>]')
    process.exit(2)
  }
}
