import type { InputHTMLAttributes } from 'react'

/** Every on/off setting: a checkbox drawn as a sliding switch. */
export const Switch = (props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role' | 'className'>) =>
  <input type="checkbox" role="switch" className="switch" {...props} />
