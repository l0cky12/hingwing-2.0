import type { UpdateCheck, UpdateWay } from '../../ipc-contract'

export type Noticed = Extract<UpdateCheck, { state: 'available' | 'ready' }>
export type Dismissed = Pick<Noticed, 'state' | 'version'>

/** The release the notice is for. A notice the user put away comes back for a newer release, or once its release is ready. */
export function noticeOf(check: UpdateCheck | undefined, dismissed: Dismissed | null): Noticed | null {
  if (check?.state !== 'available' && check?.state !== 'ready') return null
  return dismissed?.state === check.state && dismissed.version === check.version ? null : check
}

const PROBLEMS = {
  offline: "Highwing couldn't check for updates because it is offline. The installed version keeps working.",
  'rate-limited': "Highwing couldn't check for updates because GitHub asked it to wait. It will try again later, and the installed version keeps working.",
  unreadable: "Highwing couldn't read the answer about updates. It will try again later, and the installed version keeps working.",
  download: "Highwing couldn't download the new version. It will try again later, and the installed version keeps working."
} as const

export const WAY_WORDS = {
  pacman: 'Highwing asks GitHub at launch and every few hours whether a newer version is out. It never installs anything itself.',
  installer: 'Highwing asks GitHub at launch and every few hours whether a newer version is out. It downloads a new version and installs it when you quit Highwing.'
} as const

export function updateWords(check: UpdateCheck | undefined, way: UpdateWay): string {
  switch (check?.state) {
    case undefined: return ''
    case 'off': return 'Checking for updates is off.'
    case 'checking': return 'Checking for updates.'
    case 'current': return 'Highwing is up to date.'
    case 'available': return way === 'pacman'
      ? `Highwing ${check.version} is available. Run sudo pacman -Syu to install it, then restart Highwing.`
      : `Highwing ${check.version} is available. Highwing is downloading it.`
    case 'ready': return `Highwing ${check.version} is ready. It installs the next time you quit Highwing.`
    case 'failed': return PROBLEMS[check.problem]
  }
}
