import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { preferenceStore, readPreference } from '../src/main/preferences'
import { probeKeep, PROBES } from '../src/main/probes'
import { tempDir } from '../../../scripts/temp-dir'

const ON_B1 = { build: 'b-1', windowsServiceSession: false, interactive: true }
const ON_B2 = { build: 'b-2', windowsServiceSession: true, interactive: false }

describe('the probes.json file', () => {
  it('keeps each machine\'s answer apart, and a relaunch reads them back', async () => {
    const dir = tempDir('highwing-probes-')
    const first = await preferenceStore(dir, PROBES)
    probeKeep(first, 'local').save(ON_B1)
    probeKeep(first, 'ssh hermes-host').save(ON_B2)
    await first.settled()

    const relaunched = await preferenceStore(dir, PROBES)
    expect(probeKeep(relaunched, 'local').load()).toEqual(ON_B1)
    expect(probeKeep(relaunched, 'ssh hermes-host').load()).toEqual(ON_B2)
    expect(probeKeep(relaunched, 'ssh elsewhere').load()).toBeNull()
  })

  it('forgets one machine\'s answer and keeps the others', async () => {
    const dir = tempDir('highwing-probes-')
    const store = await preferenceStore(dir, PROBES)
    probeKeep(store, 'local').save(ON_B1)
    probeKeep(store, 'ssh hermes-host').save(ON_B2)
    probeKeep(store, 'local').save(null)
    await store.settled()
    expect((await preferenceStore(dir, PROBES)).get()).toEqual({ 'ssh hermes-host': ON_B2 })
  })

  it.each([
    ['a row with no build', { local: { windowsServiceSession: false, interactive: true } }],
    ['a row with an empty build', { local: { ...ON_B1, build: '' } }],
    ['a row whose purposes are not a flag', { local: { ...ON_B1, interactive: 'yes' } }],
    ['a list', [ON_B1]]
  ])('reads a file with %s as no answers, so each machine is probed again', (_what, probes) => {
    expect(readPreference(PROBES, JSON.stringify({ version: 1, probes }))).toEqual({})
  })

  it('reads a file it cannot parse as no answers', async () => {
    const dir = tempDir('highwing-probes-')
    writeFileSync(join(dir, PROBES.file), '{"version": 1, "probes": {"local": {"bui')
    expect(probeKeep(await preferenceStore(dir, PROBES), 'local').load()).toBeNull()
  })
})
