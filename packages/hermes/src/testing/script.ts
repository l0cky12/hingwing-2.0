import { dialWith, systemClock, wireSocket, type Clock, type Dialer, type WireSocket } from '../wire/link'
import type { Fixture } from './fixture'
import { RING_FRAMES, ScriptedGateway } from './gateway'
import { loopback, type Loopback, type Upgrade } from './loopback'
import type { ProfileRegistry } from './profile-rest'
import type { RuleBook } from './rules'

export interface ScriptOptions {
  /** `'instant'` for tests, `'recorded'` for the dev app (`HIGHWING_FIXTURE=fixtures/errand.jsonl pnpm dev`). */
  readonly timing?: 'instant' | 'recorded'
  /**
   * `'memory'` (default): the fake sits at the `WireSocket` seam. `'loopback'`: the same fake listens
   * on 127.0.0.1 and the client reaches it through the real dial code (`dialWith`), with the fake's
   * own single-use tickets in place of the Hermes CLI. A function: the same listener, reached through
   * the dialer the function returns for it, such as a `remoteRoute` to a fake host that mints from it.
   */
  readonly transport?: 'memory' | 'loopback' | ((gateway: Loopback) => Dialer | Promise<Dialer>)
  /**
   * Close the socket after the client received this many pushes. The story then publishes up to
   * `missed` more frames while no socket is attached, stopping early at a call it waits for, so
   * they can reach the client only through replay.
   */
  readonly drop?: { readonly afterPush: number; readonly missed: number }
  /** Frames the replay ring keeps per session. Default 512, the gateway's own bound. A small value forces `snapshot_required`. */
  readonly ringFrames?: number
  /** Paces the story and expires loopback tickets. Default the system clock. */
  readonly clock?: Clock
  /** Called with every frame the client sends, as it arrives. */
  readonly onReceived?: (frame: unknown) => void
  /** Holds every reply this long after its call arrived. Events keep their place after the replies written before them. Default 0. */
  readonly latencyMs?: number
}

export interface ScriptedDialer extends Dialer {
  /** Resolves when the story has played every step. Rejects when the client makes a call the story did not expect. */
  readonly done: Promise<void>
  readonly finished: boolean
  /** Sockets the gateway accepted. */
  readonly dials: number
  /** Every frame the client sent, parsed, in order. */
  readonly received: readonly unknown[]
  /** The index of the step the story is at. */
  readonly step: number
  /** Chats a `branch` made. A retry the gateway answered from its receipt is not counted. */
  readonly branchesMade: number
  /** The command rules every profile starts with, as the header's `rules` set them. null: the header has none. A fixture run's HTTP calls share it. */
  readonly rules: RuleBook | null
  /** The gateway's profiles, for a fixture run's HTTP calls to list and delete. */
  readonly registry: ProfileRegistry
  /** Loopback only: every upgrade the listener saw. */
  readonly upgrades: readonly Upgrade[]
  /** Stops the loopback listener. */
  close(): Promise<void>
}

/** Reads `HIGHWING_FIXTURE_LATENCY_MS`: unset or empty is 0, anything but a whole number of ms throws. */
export function fixtureLatency(text: string | undefined): number {
  if (text === undefined || text === '') return 0
  if (!/^\d+$/.test(text)) throw new Error(`HIGHWING_FIXTURE_LATENCY_MS must be a whole number of ms, not ${JSON.stringify(text)}`)
  return Number(text)
}

function memorySocket(gateway: ScriptedGateway): WireSocket {
  let open = true
  const wire = wireSocket({
    send: text => queueMicrotask(() => accepted.text(text)),
    close: () => {
      if (!open) return
      open = false
      queueMicrotask(() => accepted.closed())
    }
  }, gateway.reach)
  const accepted = gateway.accept({
    write: frame => {
      const text = JSON.stringify(frame)
      queueMicrotask(() => {
        if (open) wire.text(text)
      })
    },
    close: code => queueMicrotask(() => {
      if (!open) return
      open = false
      wire.closed(code, '')
    })
  })
  return wire.socket
}

/**
 * A `Dialer` that plays a fixture as a gateway would. It enforces the real gateway's rules, so a
 * client protocol bug fails a fixture test instead of waiting for a live provider:
 * - Closed key sets. The dispatcher's check runs on every call, from the vendored
 *   `wire/contract.openrpc.json` (`checkParams`), and each handler adds its own.
 * - Attach before act. A submit or an answer on a socket that has not created or resumed the
 *   session gets `permission_denied`.
 * - One profile per frame. A session answers only on a frame routed to the profile it lives in: the
 *   one `profile` names, else the home profile. A socket whose fixture `reach` is `'profile'` is
 *   refused `profile_mismatch` for every profile but its own, as an attach ticket is.
 * - Loopback only: the upgrade is refused when it carries an `Origin` header, a ticket that was
 *   used before or is older than 30 s, or anything but exactly one ticket subprotocol.
 * - Answers to its requests. A result or error frame must be the one the story waits for at an
 *   `answer` step, come from a socket attached to the session, and match what was recorded. Any
 *   other fails the replay, so a client that declines what it should leave open fails its fixture.
 * It answers by itself: gateway.ready, client.capabilities, runtime.describe, gateway.ping,
 * session.list, session.detach, the attach calls, `model.options` (from the header's `models`) and a
 * `session.mutate` that switches the model, which commits at once or, during a turn, when it ends. A
 * `session.mutate` that branches is answered too when the header says `branches`, in the story session or a chat beside it:
 * the child is a chat of the parent's profile, and an exact retry of a `request_id` gets the child the first one made.
 * `session.resume` and `session.events.since` are answered from the frames pushed so far (watermark, running, generation, open prompts, the
 * requests still open, the open connector card, the ring) and the current stored rows. Frames published between a `since` answer and the resume that
 * follows are written to the socket before the resume reply, as the gateway's catch-up does.
 * Beside the story it plays one Bot Chat for each bot of the header's `profiles` that names one, and
 * makes one on a titled `session.create`. An untitled `session.create` makes a new, empty chat in
 * the routed profile, `chat-<profile>-<n>`, once per `request_id`. Each of these answers each
 * message with one turn that says `<profile>: <text>`, naming the profile the submit was routed by.
 * A `session.mutate` that renames one of these chats retitles it, and `session.export` renders its title and messages.
 * The story session is the home bot's Bot Chat, unless the header says `homeBotChat: false`.
 * With a `relay` header it answers `bot_relay.deliver` for each profile as the header scripts it: `claimed` at once, and
 * the same id asked again `settled` with one reply once a delay on the clock has passed, or a refusal. Without one it knows no `bot_relay.*` method.
 * With a `tree` header it answers `projects.tree` for a profile with its chats beside the story, each branch naming the
 * chat it was made from. Without one it refuses the call as an unknown method. It pages `session.transcript` for those chats.
 * With a `paths` header it answers `complete.path` from the header's words, and its `cwd` is the story session's `info.cwd`.
 * Without one it knows no `complete.path`.
 * It reads the frames it pushes with `parseEvent`, so the envelope's field names stay in `wire/parse.ts`.
 */
export function scriptedDialer(fixture: Fixture, options: ScriptOptions = {}): ScriptedDialer {
  const clock = options.clock ?? systemClock
  const gateway = new ScriptedGateway(fixture, {
    clock, timing: options.timing ?? 'instant', ringFrames: options.ringFrames ?? RING_FRAMES, drop: options.drop ?? null,
    ...(options.onReceived === undefined ? {} : { onReceived: options.onReceived }),
    ...(options.latencyMs === undefined ? {} : { latencyMs: options.latencyMs })
  })
  const { transport = 'memory' } = options
  let listener: Promise<Loopback> | null = null
  let upgrades: readonly Upgrade[] = []
  const listening = async () => {
    const held = await (listener ??= loopback(gateway, clock))
    upgrades = held.upgrades
    return held
  }
  let routed: Promise<Dialer> | null = null
  const dial: Dialer = transport === 'memory'
    ? async () => memorySocket(gateway)
    : transport === 'loopback'
      ? dialWith(async () => (await listening()).mint(gateway.reach))
      : async request => (await (routed ??= listening().then(transport)))(request)
  return Object.defineProperties((request: { readonly start: boolean }) => dial(request), {
    done: { value: gateway.done },
    finished: { get: () => gateway.finished },
    dials: { get: () => gateway.dials },
    received: { get: () => gateway.received },
    step: { get: () => gateway.step },
    branchesMade: { get: () => gateway.branchesMade },
    rules: { value: gateway.rules },
    registry: { value: gateway.registry },
    upgrades: { get: () => upgrades },
    close: { value: async () => (await listener)?.close() }
  }) as ScriptedDialer
}
