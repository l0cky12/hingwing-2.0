import { describe, expect, it } from 'vitest'
import type { Screen } from '@highwing/hermes/domain'
import { closedWords, CONTROL_WORDS, failedWords, pressOf, stepFixOf, stoppedWords, WAIT_WORDS } from '../src/renderer/computer/computer-model'

describe('the computer view', () => {
  it('says plainly when this Hermes cannot show its screen, and what it waits for', () => {
    expect(WAIT_WORDS.unavailable).toBe("This Hermes can't show its screen.")
    expect(WAIT_WORDS.starting).toBe('Starting the screen')
  })

  it('offers Start for a screen that is off, Install with the command where its programs are missing, and nothing where Hermes can do neither', () => {
    expect(stoppedWords({ needs: 'start' })).toMatchObject({ words: "Hermes's screen is off.", command: null, press: { label: 'Start screen', do: 'startScreen' } })
    expect(stoppedWords({ needs: 'install', command: 'sudo apt-get install -y xfwm4' })).toMatchObject({ command: 'sudo apt-get install -y xfwm4', press: { label: 'Install', do: 'installScreen' } })
    expect(stoppedWords({ needs: 'packages' }).press).toBeNull()
    expect(stoppedWords({ needs: 'host' }).press).toBeNull()
    expect(stoppedWords({ needs: 'blocked', why: 'Only 512 MB of memory is free.' })).toMatchObject({ detail: 'Only 512 MB of memory is free.', press: null })
  })

  it('says how an install failed and what to do with the command', () => {
    expect(failedWords({ why: 'no-password' })).toContain('got no password')
    expect(failedWords({ why: 'error', code: 100 })).toContain('code 100')
  })

  it('offers Start under a step that found no display, the view where the screen needs more, and nothing once it runs', () => {
    const off = (setup: Extract<Screen, { state: 'off' }>['setup']): Screen => ({ state: 'off', setup, failed: null, log: [] })
    expect(stepFixOf(off({ needs: 'start' })).press).toEqual({ label: 'Start screen', act: 'start' })
    expect(stepFixOf(off({ needs: 'install', command: 'sudo apt-get install -y xfwm4' })).press).toEqual({ label: 'Set up the screen', act: 'open' })
    expect(stepFixOf({ state: 'on', control: 'agent', thumbnail: null })).toEqual({ words: expect.stringContaining('running now'), press: null })
    expect(stepFixOf({ state: 'unavailable' }).press).toBeNull()
    expect(stepFixOf(undefined).words).toBe('The machine Hermes runs on has no display, so the bot had no screen to use.')
  })

  it('offers to take control from whoever has it, and to hand it back once the user has it', () => {
    expect([pressOf('agent'), pressOf('someone'), pressOf('you')]).toEqual([
      { label: 'Take control', take: true }, { label: 'Take control', take: true }, { label: 'Hand back', take: false }
    ])
    expect(CONTROL_WORDS).toEqual({ agent: 'Hermes has control', you: 'You have control', someone: 'Someone else has control' })
  })

  it('watches again when another person took control, and says why for any other close', () => {
    expect(closedWords(4000).again).toBe(true)
    expect(closedWords(4001)).toEqual({ words: 'The screen stopped.', again: false })
    expect(closedWords(1000)).toEqual({ words: 'The live view closed.', again: false })
    expect(closedWords(4404)).toEqual({ words: "Highwing couldn't reach the screen.", again: false })
  })
})
