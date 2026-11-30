/**
 * Where a socket's ticket comes from: client rules 1 to 4 of Hermes's SSH client contract
 * (website/docs/developer-guide/gateway-ssh-clients.md), for the Hermes on this computer and for
 * one on another machine.
 */
import { homedir } from 'node:os'
import { CHECK_FAILURES } from '../domain/reach'
import { DialError, dialWith, EXIT_KINDS, GATEWAY_PROTOCOL, profiled, systemClock, TICKET_PREFIX, TicketRefused, type CallHermes, type Clock, type HermesAsk, type Mint } from './link'
import { cantReach, DOWNLOAD_FIRST_BYTE_MS, downloadAsk, downloadedOf, unminted, WHOLE_DOWNLOAD_MS, type Download } from './download'
import { askWithTicket, sendWithTicket } from './native-http'
import type { Route } from './remote'
import { ASK_INTERACTIVE, ASK_NATIVE_HTTP, askNativeHttp, askProfileRegistry, ATTACH, attachContextOf, attachedOf, hermesCandidates, httpTicketOf, NOT_FOUND, originOf, PROBE, probeOf, runFirst, SERVE, servedOf, type AttachContext, type Attached, type HermesArgs, type ProbeFailure, type Served, type SshRun } from './ssh'
import { CANT_REACH, CANT_TRANSCRIBE, TRANSCRIBE_MS, TRANSCRIBE_PATH, transcribeBody, transcriptOf, type Transcribe } from './transcribe'

export type RunHermes = (args: HermesArgs, options: { readonly deadlineMs: number; readonly input?: string }) => Promise<SshRun>

const PROBE_KINDS: Readonly<Record<ProbeFailure, DialError['kind']>> = {
  unreachable: 'unreachable', 'ssh-missing': 'ssh-missing', 'ssh-denied': 'ssh-denied', 'ssh-check': 'ssh-check', 'host-changed': 'host-changed',
  'hermes-not-found': 'hermes-missing', 'hermes-too-old': 'incompatible'
}

const PROBE_MS = 20_000
/** attach's own `--timeout`, plus ssh's ConnectTimeout and room to exit. */
const ATTACH_MS = { start: 90_000, retry: 35_000 } as const
const SERVE_MS = 20_000
/** Half the 30 seconds a ticket lives (gateway-ssh-clients.md), so one minted beside an attach that took longer is asked for again. */
const EARLY_TICKET_MS = 15_000
const READ_MS = 10_000

/** A probe's answer, kept for the Hermes build that gave it. A build mints the same purposes for as long as it is installed, and `hermes update` installs another. */
export interface KeptProbe { readonly build: string; readonly windowsServiceSession: boolean; readonly interactive: boolean }

/** Where one machine's probe answer is kept between launches. */
export interface ProbeKeep {
  load(): KeptProbe | null
  /** null: forgets it. */
  save(probe: KeptProbe | null): void
}

/**
 * `loaded`: kept from an earlier launch and not yet held up against an attach of this one. `pinned`: held up against
 * one, with the build it named, null when it named none.
 */
type Answer =
  | { readonly from: 'unprobed'; readonly windowsServiceSession: false; readonly interactive: false }
  | { readonly from: 'probed'; readonly windowsServiceSession: boolean; readonly interactive: boolean }
  | ({ readonly from: 'loaded' } & KeptProbe)
  | { readonly from: 'pinned'; readonly build: string | null; readonly windowsServiceSession: boolean; readonly interactive: boolean }

const ATTACH_ONLY: Answer = { from: 'unprobed', windowsServiceSession: false, interactive: false }

export interface MintOptions {
  /** How the words name the gateway's machine. null: this computer, whose failures keep the link's own words. */
  readonly machine: string | null
  /** Client rule 4: turns the gateway's loopback url into one this computer can dial. */
  readonly forward: (url: string) => Promise<string>
  /**
   * What a probe that got no answer means. `'refuse'`: the dial fails with the probe's words, as
   * the setup check does. `'attach'`: the dial goes on with attach alone, the path from before the
   * probe existed (client rule 1).
   */
  readonly unprobed: 'refuse' | 'attach'
  /** Where this machine's probe answer is kept, so a launch whose Hermes was not updated runs no probe. Absent: kept for the life of the route. */
  readonly probes?: ProbeKeep
  readonly clock?: Clock
}

/**
 * Each dial probes (once per answer, which a `ProbeKeep` keeps across launches for as long as attach names the same build),
 * attaches for the gateway's address, and on a Hermes that lists `interactive` asks `--serve` for the ticket that reaches
 * every profile. A Hermes that does not list it, or answers `unsupported_purpose`, is dialed with the ticket attach
 * returned, which reaches one profile. A `--serve` that fails is a `DialError` like any other: once the probe answered,
 * nothing falls back (client rule 1).
 *
 * `--serve` runs beside attach, which saves one Hermes start. It finds only a gateway that already runs, so when attach had
 * to start one, or the two found different gateways, `--serve` runs again once attach is done.
 */
export function mintWith(run: RunHermes, options: MintOptions): Mint {
  const { machine, probes, clock = systemClock } = options
  const failed = (failure: ProbeFailure) => new DialError(PROBE_KINDS[failure], machine === null ? undefined : CHECK_FAILURES[failure].words(machine))
  const ran = async (...asked: Parameters<RunHermes>) => {
    const result = await run(...asked)
    if (!result.ok) throw failed(result.why)
    if (result.code === NOT_FOUND) throw failed('hermes-not-found')
    return result
  }
  const serve = async (): Promise<Served> => {
    const result = await ran(SERVE, { deadlineMs: SERVE_MS, input: ASK_INTERACTIVE })
    return servedOf(result.code, result.stdout)
  }

  const kept = probes?.load() ?? null
  /** Only an answer is kept, so a machine that was unreachable is asked again. */
  let probed: Promise<Answer> | null = kept === null ? null : Promise.resolve({ from: 'loaded', ...kept })
  const probe = () => (probed ??= run(PROBE, { deadlineMs: PROBE_MS }).then((result): Answer => {
    const reply = result.ok ? probeOf(result.code, result.stdout) : { ok: false as const, failure: result.why }
    if (reply.ok) return { from: 'probed', windowsServiceSession: reply.windowsServiceSession, interactive: reply.interactive }
    probed = null
    if (options.unprobed === 'attach') return ATTACH_ONLY
    throw failed(reply.failure)
  }))

  const stale = (answer: Answer, context: AttachContext | null) =>
    (answer.from === 'loaded' || answer.from === 'pinned') && context !== null &&
    (context.build !== answer.build || (context.windowsServiceSession ?? answer.windowsServiceSession) !== answer.windowsServiceSession)
  const forget = () => {
    probes?.save(null)
    probed = null
  }
  const pin = (answer: Answer, context: AttachContext | null) => {
    if (answer.from !== 'probed' && answer.from !== 'loaded') return
    if (context === null) {
      // A fresh answer serves only the dial that probed it, so one no attach reply confirmed is asked again.
      if (answer.from === 'probed') probed = null
      return
    }
    const { windowsServiceSession, interactive } = answer
    // Only an answer that lists `interactive` is kept: one made wrong by an update between the probe and attach then costs a `--serve` that answers `unsupported_purpose`, not a socket that reaches one profile until the next update.
    if (answer.from === 'probed' && context.build !== null && interactive) probes?.save({ build: context.build, windowsServiceSession, interactive })
    probed = Promise.resolve({ from: 'pinned', build: context.build, windowsServiceSession, interactive })
  }

  const sameGateway = (served: Served | null, attached: Attached): served is Served =>
    served !== null && served.is !== 'failed' && served.instanceId !== null && served.instanceId === attached.instanceId
  const attachOnce = (starts: boolean) => ran(starts ? ATTACH.start : ATTACH.retry, { deadlineMs: starts ? ATTACH_MS.start : ATTACH_MS.retry })

  const mint: Mint = async ({ start }) => {
    const answer = await probe()
    // Client rule 2: a Windows service session only attaches. A gateway it started would refuse that user's own windows.
    // An answer this dial did not probe may be another login's, so its attach starts nothing until the reply names this login's session.
    const mayStart = start && !answer.windowsServiceSession
    const startsFirst = mayStart && (answer.from === 'probed' || answer.from === 'unprobed')
    const asked = clock.now()
    const attaching = attachOnce(startsFirst)
    const early = answer.interactive ? serve().catch(() => null) : null
    let attach = await attaching
    const context = attachContextOf(attach.stdout)
    if (stale(answer, context)) {
      forget()
      return mint({ start })
    }
    pin(answer, context)
    if (mayStart && !startsFirst && attach.code !== 0 && context !== null) {
      if (context.windowsServiceSession !== false) {
        forget()
        return mint({ start })
      }
      attach = await attachOnce(true)
    }
    if (attach.code !== 0) {
      const kind = EXIT_KINDS[attach.code] ?? 'inaccessible'
      throw kind === 'not-running' && answer.windowsServiceSession && machine !== null
        ? new DialError(kind, `Hermes isn't running on ${machine}. Start it from a normal window on that machine's desktop.`)
        : new DialError(kind)
    }
    const attached = attachedOf(attach.stdout)
    if (attached === null) throw new DialError('incompatible')
    const bound = async () => ({ url: await options.forward(attached.url), protocols: attached.protocols, reach: 'profile' as const })
    if (early === null) return bound()
    const first = await early
    const served = sameGateway(first, attached) && clock.now() - asked < EARLY_TICKET_MS ? first : await serve()
    if (served.is === 'failed') throw new DialError(served.kind)
    // Another gateway answered than the one attach found: it was replaced in between. The retry attaches again.
    if (served.instanceId === null || served.instanceId !== attached.instanceId) throw new DialError('dropped')
    if (served.is === 'unsupported') return bound()
    return { url: await options.forward(attached.url), protocols: [GATEWAY_PROTOCOL, TICKET_PREFIX + served.ticket], reach: 'host' }
  }
  return mint
}

const EXIT_AS_LOCATOR: Readonly<Record<'missing' | 'cut', number>> = { missing: NOT_FOUND, cut: 7 }

/**
 * A transcription through the gateway's HTTP routes: `--serve` mints a one-use `native-http`
 * ticket and names the gateway's loopback origin, which `reach` turns into one this computer can
 * dial, and the recording is posted there. A Hermes that mints no such ticket cannot transcribe
 * for Highwing. Nothing is started: with no gateway running, there is nothing to reach.
 */
export function transcribeWith(run: RunHermes, reach: (origin: string) => Promise<string>): Transcribe {
  return async (recording, signal) => {
    const result = await run(SERVE, { deadlineMs: SERVE_MS, input: ASK_NATIVE_HTTP }).catch(() => null)
    if (result === null || !result.ok) return CANT_REACH
    const served = servedOf(result.code, result.stdout)
    if (served.is === 'unsupported') return CANT_TRANSCRIBE
    const origin = originOf(result.stdout)
    if (served.is === 'failed' || origin === null) return CANT_REACH
    try {
      const { status, body } = await sendWithTicket(await reach(origin), served.ticket, { method: 'POST', path: TRANSCRIBE_PATH, json: transcribeBody(recording), ms: TRANSCRIBE_MS, signal })
      return transcriptOf(status, body)
    } catch {
      return CANT_REACH
    }
  }
}

/** A fresh ticket for one request, bound to `profile`'s home when it names one: Hermes's ticket is single use and lives 30 seconds (gateway-ssh-clients.md, client rule 3). */
async function httpTicket(run: RunHermes, input: string): Promise<{ readonly origin: string; readonly ticket: string }> {
  const serve = await run(SERVE, { deadlineMs: SERVE_MS, input })
  const minted = serve.ok ? httpTicketOf(serve.code, serve.stdout) : { refused: null }
  if ('refused' in minted) throw new TicketRefused(minted.refused)
  return minted
}

/**
 * Where a ticket's request goes: the gateway's `origin`, as this computer reaches it. `ms`: how long Hermes may stay silent
 * before it starts to answer, which a relay waits.
 */
type Forward = (origin: string, ms: number) => Promise<string>

/**
 * The line that asks for a request's ticket. Hermes refuses a `native-http` ticket for a DELETE of a profile and takes only a
 * `native-profile-registry` ticket minted for that profile (hermes_cli/dashboard_auth/native_http.py:107-110, :142-181).
 */
const ticketAsk = ({ method, profile }: Pick<HermesAsk, 'method' | 'profile'>): string =>
  method === 'DELETE' && profile !== null ? askProfileRegistry(profile) : askNativeHttp(profile)

/** A fresh ticket per request, bound to the profile the request names. */
export function callWith(run: RunHermes, forward: Forward): CallHermes {
  return async ask => {
    const minted = await httpTicket(run, ticketAsk(ask))
    const { path, json } = profiled(ask)
    const ms = ask.ms ?? READ_MS
    return sendWithTicket(await forward(minted.origin, ms), minted.ticket, { method: ask.method, path, json, ms, maxBytes: ask.maxBytes })
  }
}

/** The ticket is bound to the file's bot: the route checks `?profile=` against the profile the ticket was minted for. */
export function downloadWith(run: RunHermes, forward: Forward): Download {
  return async (file, signal) => {
    const ask = downloadAsk(file)
    try {
      const minted = await httpTicket(run, askNativeHttp(ask.profile))
      const answer = await askWithTicket(await forward(minted.origin, DOWNLOAD_FIRST_BYTE_MS), minted.ticket, { method: ask.method, path: profiled(ask).path, ms: WHOLE_DOWNLOAD_MS, signal }, '*/*')
      const header = (name: string) => {
        const value = answer.headers[name]
        return typeof value === 'string' ? value : null
      }
      return await downloadedOf({ status: answer.statusCode ?? 0, header, body: answer }, file)
    } catch (error) {
      return error instanceof TicketRefused ? unminted(error.code, file) : cantReach(file)
    }
  }
}

/** The gateway of the Hermes on this computer. */
export function liveRoute(options: { readonly hermesBin?: string; readonly clock?: Clock; readonly probes?: ProbeKeep } = {}): Route {
  const { signal } = new AbortController()
  const bins = options.hermesBin === undefined ? hermesCandidates(process.platform, homedir()) : [options.hermesBin]
  const run: RunHermes = async (args, asked) => {
    const tool = await runFirst(bins, args, { ...asked, signal, ...(options.clock === undefined ? {} : { clock: options.clock }) })
    if (tool.end === 'exit') return { ok: true, code: tool.code, stdout: tool.stdout }
    return { ok: true, code: EXIT_AS_LOCATOR[tool.end], stdout: '' }
  }
  const here = async (url: string) => url
  return {
    dial: dialWith(mintWith(run, {
      machine: null, forward: here, unprobed: 'attach',
      ...(options.probes === undefined ? {} : { probes: options.probes }), ...(options.clock === undefined ? {} : { clock: options.clock })
    })), call: callWith(run, here), transcribe: transcribeWith(run, here), download: downloadWith(run, here),
    dispose: () => {}
  }
}
