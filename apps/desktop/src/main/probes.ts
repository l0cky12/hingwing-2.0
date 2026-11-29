import type { KeptProbe, ProbeKeep } from '@highwing/hermes'
import type { Preference, PreferenceStore } from './preferences'

export type Machine = 'local' | `ssh ${string}`
export type KeptProbes = Readonly<Partial<Record<Machine, KeptProbe>>>

const isKeptProbe = (raw: unknown): raw is KeptProbe => {
  if (raw === null || typeof raw !== 'object') return false
  const { build, windowsServiceSession, interactive } = raw as Record<string, unknown>
  return typeof build === 'string' && build !== '' && typeof windowsServiceSession === 'boolean' && typeof interactive === 'boolean'
}

const isKeptProbes = (raw: unknown): raw is KeptProbes => raw !== null && typeof raw === 'object' && !Array.isArray(raw) && Object.values(raw).every(isKeptProbe)

export const PROBES: Preference<KeptProbes> = { file: 'probes.json', key: 'probes', is: isKeptProbes, fallback: {} }

export function probeKeep(store: PreferenceStore<KeptProbes>, machine: Machine): ProbeKeep {
  return {
    load: () => store.get()[machine] ?? null,
    save: probe => {
      const others = Object.entries(store.get()).filter(([held]) => held !== machine)
      store.set(Object.fromEntries(probe === null ? others : [...others, [machine, probe]]))
    }
  }
}
