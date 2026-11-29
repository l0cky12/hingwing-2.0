import { machineOf, type SshHost } from '../domain/reach'
import type { Download } from './download'
import { DialError, dialWith, type CallHermes, type Clock, type Dialer, type Mint } from './link'
import { relay, sshExec, UPGRADE_MS } from './ssh'
import { callWith, downloadWith, mintWith, transcribeWith, type ProbeKeep, type RunHermes } from './tickets'
import { TRANSCRIBE_MS, type Transcribe } from './transcribe'

/** A way to reach one gateway, and the processes that way holds. */
export interface Route {
  readonly dial: Dialer
  /** Speech to text by this gateway's Hermes. */
  readonly transcribe: Transcribe
  /** Calls the gateway's HTTP API as this route's user. */
  readonly call: CallHermes
  /** One file of a bot's chat from the machine the gateway runs on, through its download route. */
  readonly download: Download
  /** Ends every process and relay of this route, and refuses later dials. Call it after closing the `Hermes` that dials through it. */
  dispose(): void
}

function tunnelOf(address: string, protocol: 'ws:' | 'http:'): { readonly port: number; readonly path: string } | null {
  const url = URL.parse(address)
  const port = Number(url?.port)
  return url !== null && url.protocol === protocol && port > 0 ? { port, path: url.pathname + url.search } : null
}

/**
 * The gateway on another machine, over Hermes's SSH client contract. Each dial runs the commands of
 * `mintWith` there for a fresh ticket and the gateway's current loopback port, relays one
 * connection to that port through `ssh -W`, and dials the relay with the code the local route
 * uses. A gateway that restarted on another port needs no handling, because the next attach names
 * it. The ticket travels from a command's stdout to the upgrade and nowhere else.
 */
export function remoteRoute(host: SshHost, { probes, ...options }: { readonly sshBin?: string; readonly clock?: Clock; readonly probes?: ProbeKeep } = {}): Route {
  const life = new AbortController()
  const { signal } = life

  const run: RunHermes = (args, asked) => sshExec(host, args, { ...options, ...asked, signal })
  /** Each relay carries one connection, so another socket to the gateway gets one of its own, to the port the attach of its dial named. */
  const farPorts = new Map<string, number>()
  const relayed = async (port: number, path: string) => `ws://127.0.0.1:${await relay(host, port, { ...options, signal })}${path}`

  const minted = mintWith(run, {
    machine: machineOf({ kind: 'remote', host }),
    unprobed: 'refuse',
    ...(probes === undefined ? {} : { probes }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    forward: async url => {
      const tunnel = tunnelOf(url, 'ws:')
      if (tunnel === null) throw new DialError('incompatible')
      const local = await relayed(tunnel.port, tunnel.path)
      farPorts.set(local, tunnel.port)
      return local
    }
  })
  /**
   * The gateway's loopback HTTP origin, relayed to this computer. The far side stays silent until Hermes answers, so the relay
   * waits as long as the request may, and never less than an upgrade may.
   */
  const forward = async (origin: string, ms: number) => {
    const tunnel = tunnelOf(origin, 'http:')
    if (tunnel === null) throw new Error('Hermes named an HTTP address Highwing cannot forward.')
    return `http://127.0.0.1:${await relay(host, tunnel.port, { ...options, signal, firstByteMs: Math.max(ms, UPGRADE_MS) })}`
  }

  /** A dial that a dispose cut short fails as `dropped`, whatever its killed ssh looked like. */
  const mint: Mint = async request => {
    try {
      const endpoint = await minted(request)
      const port = farPorts.get(endpoint.url)
      farPorts.delete(endpoint.url)
      return port === undefined ? endpoint : { ...endpoint, sibling: path => relayed(port, path) }
    } catch (error) {
      throw signal.aborted ? new DialError('dropped') : error
    }
  }

  return {
    dial: dialWith(mint),
    call: callWith(run, forward),
    transcribe: transcribeWith(run, origin => forward(origin, TRANSCRIBE_MS)),
    download: downloadWith(run, forward),
    dispose: () => life.abort()
  }
}
