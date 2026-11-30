import type { UpdateCheck } from '../../ipc-contract'

/** The release a banner is about, or null when nothing is newer or the user put this version away. */
export function noticeOf(check: UpdateCheck | undefined, dismissed: string | null): Extract<UpdateCheck, { state: 'available' }> | null {
  return check?.state === 'available' && check.version !== dismissed ? check : null
}

const PROBLEMS = {
  offline: "Highwing couldn't check for updates because it is offline. The installed version keeps working.",
  'rate-limited': "Highwing couldn't check for updates because GitHub asked it to wait. It will try again later, and the installed version keeps working.",
  unreadable: "Highwing couldn't read the answer about updates. It will try again later, and the installed version keeps working."
} as const

/** What Settings says of the last check, in plain words. */
export function updateWords(check: UpdateCheck | undefined): string {
  switch (check?.state) {
    case undefined: return ''
    case 'off': return 'Checking for updates is off.'
    case 'checking': return 'Checking for updates.'
    case 'current': return 'Highwing is up to date.'
    case 'available': return `Highwing ${check.version} is available. Run sudo pacman -Syu to install it, then restart Highwing.`
    case 'failed': return PROBLEMS[check.problem]
  }
}
