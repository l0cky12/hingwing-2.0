import type { ReactNode } from 'react'

export const ICON = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const

const PIN = 'M9 4h6l-1 6 3 3v2H7v-2l3-3z'

const GLYPHS = {
  copy: <><rect width="14" height="14" x="8" y="8" rx="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></>,
  check: <path d="M20 6 9 17l-5-5" />,
  reply: <><path d="m9 17-5-5 5-5" /><path d="M20 18v-2a4 4 0 0 0-4-4H4" /></>,
  edit: <><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></>,
  regenerate: <><path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" /></>,
  react: <><circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2" /><path d="M9 9h.01M15 9h.01" /></>,
  more: <><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /><circle cx="5" cy="12" r="1" /></>,
  pin: <><path d={PIN} /><path d="M12 15v6" /></>,
  unpin: <><path d={PIN} /><path d="M12 15v6M3 3l18 18" /></>,
  delete: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  popOut: <><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></>,
  bell: <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a2 2 0 0 0 3.4 0" /></>,
  bellOff: <><path d="M8.7 3A6 6 0 0 1 18 8c0 2 .3 3.7.6 5M17 17H3s3-2 3-9c0-.6.1-1.2.3-1.7" /><path d="M10.3 21a2 2 0 0 0 3.4 0M2 2l20 20" /></>,
  previous: <path d="m15 18-6-6 6-6" />,
  next: <path d="m9 18 6-6-6-6" />,
  save: <><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></>,
  close: <path d="M18 6 6 18M6 6l12 12" />,
  zoomIn: <path d="M12 5v14M5 12h14" />,
  zoomOut: <path d="M5 12h14" />,
  needsYou: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5h.01" /></>,
  tasks: <><rect width="5" height="16" x="3" y="4" rx="1" /><rect width="5" height="10" x="10" y="4" rx="1" /><rect width="4" height="13" x="17" y="4" rx="1" /></>
} as const satisfies Record<string, ReactNode>

export type IconName = keyof typeof GLYPHS

export function Icon({ name, size = 16 }: { readonly name: IconName; readonly size?: number }) {
  return <svg {...ICON} width={size} height={size}>{GLYPHS[name]}</svg>
}
