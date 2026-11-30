const MODULE = /\.[cm]?[jt]sx?$/
const DECLARATION = /\.d\.[cm]?ts$/

/** What an import names: the path with no module extension, so `./Sides` is both `Sides.tsx` and `Sides.ts`. Any other file is named in full. */
const specifierOf = (path: string) => path.replace(MODULE, '')

const foldersOf = (path: string) => path.split('/').slice(0, -1).map((_, depth, parts) => parts.slice(0, depth + 1).join('/'))

/**
 * The tracked paths that Windows and macOS can't tell apart: files or folders whose names differ only in case, and modules
 * one import names on a disk that ignores case. Each group is sorted.
 */
export function clashes(paths: readonly string[]): string[][] {
  const named = new Map<string, Set<string>>()
  const add = (key: string, path: string) => named.set(key, (named.get(key) ?? new Set()).add(path))
  for (const path of paths) {
    // A declaration file types the module beside it, so it and that module are one import, not two.
    add((DECLARATION.test(path) ? path : specifierOf(path)).toLowerCase(), path)
    for (const folder of foldersOf(path)) add(`${folder.toLowerCase()}/`, `${folder}/`)
  }
  return [...named.values()].filter(same => same.size > 1).map(same => [...same].sort())
}
