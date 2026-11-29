import { useEffect, useRef } from 'react'
import type { Cue } from '../ipc-contract'
import { useTopic } from './store'

/** One note of a cue: its pitch, its wave, when it starts and how long it rings, in seconds, and how loud it starts. */
interface Note { readonly hz: number; readonly wave: OscillatorType; readonly at: number; readonly rings: number; readonly level: number }

const CUE_NOTES: { readonly [C in Cue]: readonly Note[] } = {
  chime: [{ hz: 880, wave: 'sine', at: 0, rings: 0.5, level: 0.16 }, { hz: 1318.5, wave: 'sine', at: 0.12, rings: 0.7, level: 0.12 }],
  bell: [{ hz: 659.3, wave: 'sine', at: 0, rings: 1.4, level: 0.18 }, { hz: 1318.5, wave: 'sine', at: 0, rings: 0.9, level: 0.06 }, { hz: 1977.8, wave: 'sine', at: 0, rings: 0.5, level: 0.03 }],
  blip: [{ hz: 1046.5, wave: 'triangle', at: 0, rings: 0.09, level: 0.14 }, { hz: 1568, wave: 'triangle', at: 0.08, rings: 0.1, level: 0.12 }]
}

let audio: AudioContext | null = null

/** `after`: seconds to wait first. */
export function playCue(cue: Cue, after = 0): void {
  audio ??= new AudioContext()
  const out = audio
  const start = out.currentTime + 0.01 + after
  for (const { hz, wave, at, rings, level } of CUE_NOTES[cue]) {
    const note = out.createOscillator()
    const gain = out.createGain()
    note.type = wave
    note.frequency.value = hz
    const from = start + at
    gain.gain.setValueAtTime(0, from)
    gain.gain.linearRampToValueAtTime(level, from + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, from + rings)
    note.connect(gain).connect(out.destination)
    note.start(from)
    note.stop(from + rings + 0.02)
  }
}

const APART = 0.35
const PLAYED_AT_ONCE = 3

/**
 * Plays the picked cue once for each rise of main's count, a little apart when one update carries several. The count a window first
 * reads is old news, so it plays nothing.
 */
export function CuePlayer(): null {
  const count = useTopic('cue')
  const cue = useTopic('sounds')?.cue ?? 'chime'
  const heard = useRef<number | null>(null)
  useEffect(() => {
    if (count === undefined) return
    if (heard.current !== null) for (let at = 0; at < Math.min(count - heard.current, PLAYED_AT_ONCE); at++) playCue(cue, at * APART)
    heard.current = count
  }, [count, cue])
  return null
}
