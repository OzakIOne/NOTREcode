import type { DurableObjectState, RateLimit } from '@cloudflare/workers-types'
import { AlarmScheduler, type Wake } from './alarm-scheduler.ts'
import { type AgentProfileEnv, makeProfileApp, type ProfileApp } from './agent-profile.ts'
import type { PairingProfileEnv } from './pairing-profile.ts'
import { requestGate, roomGate } from './room-gate.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

interface ThreadsNamespace {
  getByName(name: string): { fetch(request: Request): Promise<Response> }
}

/**
 * What this deployment binds. The agent loop is off unless `NOTRECODE_AGENT_LOOP` is `on`, and then needs its limits;
 * see `./agent-profile.ts`. Pairing is off unless `NOTRECODE_PAIRING` is `on` and `RELAY` is bound; see `./pairing-profile.ts`.
 */
export interface WorkerEnv extends AgentProfileEnv, PairingProfileEnv {
  /** Durable Object namespace: one instance per installation, each with its own SQLite database. */
  readonly THREADS: ThreadsNamespace
  /** Durable Object namespace: one relay room per rendezvous id (`/v1/rendezvous/<id>`); stores nothing. */
  readonly RELAY?: ThreadsNamespace | undefined
  /** Per caller's address, counted before a relay room is reached (`alchemy.cloudflare.ts`). Absent in a local workerd run. */
  readonly ROOM_THROTTLE?: Pick<RateLimit, 'limit'> | undefined
  /** Per caller's address, counted before an installation's object is reached, on every other route. */
  readonly REQUEST_THROTTLE?: Pick<RateLimit, 'limit'> | undefined
  /** Bearer token every HTTP caller must present. Bind it as a secret (`secret_text`) at deploy time. */
  readonly NOTRECODE_TOKEN: string
  /** Participant id stamped into writes. Default `cloudflare-worker`. */
  readonly NOTRECODE_PARTICIPANT?: string | undefined
  /** Installation an unlabelled request belongs to. Default: the first of `NOTRECODE_INSTALLATIONS`, else `default`. */
  readonly NOTRECODE_INSTALLATION?: string | undefined
  /**
   * Comma-separated installations this deployment serves; a request naming any other one is answered 404 before an
   * object is created. Empty or unset: `NOTRECODE_INSTALLATION` alone.
   */
  readonly NOTRECODE_INSTALLATIONS?: string | undefined
  /** The commit id this deployment was built from, answered on `GET /health` as `build`. Unset: no `build` field. */
  readonly NOTRECODE_BUILD?: string | undefined
  /** `1` mounts the kernel probe at `GET /probe` for rollout checks. Anything else (the default) leaves it out. */
  readonly NOTRECODE_PROBE?: string | undefined
}

export interface ThreadsObjectAlarmOptions {
  /**
   * Delivers one due wake, after the alarm claimed it. This profile exposes no triggers operation yet, so the consumer
   * is supplied where the object is composed; without one, `alarm()` fails with a message naming the option rather than
   * dropping the wake.
   */
  readonly deliver?: (wake: Wake) => Promise<void>
}

/**
 * One notrecode kernel per Durable Object instance, storing threads in the object's own SQLite database. A plain class
 * (no `extends DurableObject`) is enough for `fetch` and `alarm`; RPC would need the Cloudflare base class.
 */
export class ThreadsObject {
  readonly #state: DurableObjectState
  readonly #env: WorkerEnv
  readonly #deliver: ((wake: Wake) => Promise<void>) | undefined
  /**
   * The object's wake scheduler: scheduled wakes in its own storage, and the alarm that fires them. The Workers host for
   * the triggers plugin's `timer` source once a profile exposes it.
   */
  readonly alarms: AlarmScheduler
  #app: ProfileApp | undefined

  constructor(state: DurableObjectState, env: WorkerEnv, alarm: ThreadsObjectAlarmOptions = {}) {
    this.#state = state
    this.#env = env
    this.alarms = new AlarmScheduler(state.storage)
    this.#deliver = alarm.deliver
  }

  /** Built on the first request, inside the Durable Object's event context, so SQLite transactions are legal. */
  fetch(request: Request): Promise<Response> {
    this.#app ??= makeProfileApp({
      env: this.#env,
      relay: this.#env.RELAY,
      storage: this.#state.storage,
      token: this.#env.NOTRECODE_TOKEN ?? '',
      participantId: this.#env.NOTRECODE_PARTICIPANT ?? 'cloudflare-worker',
      probe: this.#env.NOTRECODE_PROBE === '1',
      ...(this.#env.NOTRECODE_BUILD ? { build: this.#env.NOTRECODE_BUILD } : {}),
    })
    return this.#app.handler(request)
  }

  /**
   * The Durable Object alarm: one delivery per due wake, then the alarm is re-armed for the next one (inside `claim`),
   * so it keeps ticking after the object is evicted and recreated. workerd may run the same alarm more than once, so a
   * wake is claimed by id before it is delivered and is never delivered twice.
   *
   * A delivery that throws costs only its own wake: the claim is kept, which leaves the wake listed with its `firedAt`
   * for diagnosis, and never retried on its own — the ambiguous work is not run again behind the consumer's back. The
   * rest of the claimed batch is delivered and settled, and the batch ends with one bounded error naming how many of
   * how many deliveries failed and none of their ids, threads or payloads.
   */
  async alarm(): Promise<void> {
    const deliver = this.#deliver
    if (deliver === undefined)
      throw new Error(
        'ThreadsObject.alarm(): this profile has no wake consumer. Pass `deliver` in the ThreadsObject options before scheduling wakes (see deploy/src/alarm-scheduler.ts).',
      )
    const claimed = await this.alarms.claim(WallClock.currentTimeMillis())
    let failed = 0
    for (const wake of claimed) {
      try {
        await deliver(wake)
      } catch {
        failed += 1
        continue
      }
      await this.alarms.settle(wake.id)
    }
    if (failed > 0)
      throw new Error(
        `ThreadsObject.alarm(): delivery failed for ${failed} of ${claimed.length} claimed wakes. Each failed wake stays claimed and listed for diagnosis, and is not retried; fix the consumer before its thread waits on that wake (see deploy/src/alarm-scheduler.ts).`,
      )
  }
}

/** The installation a request names, or `undefined` when it names one this deployment does not serve. */
const installationOf = (request: Request, env: WorkerEnv): string | undefined => {
  const listed = (env.NOTRECODE_INSTALLATIONS ?? '')
    .split(',')
    .map(name => name.trim())
    .filter(name => name !== '')
  const fallback = env.NOTRECODE_INSTALLATION ?? listed[0] ?? 'default'
  const served = listed.length === 0 ? [fallback] : listed
  const named = request.headers.get('x-notrecode-installation') ?? fallback
  return served.includes(named) ? named : undefined
}

const noSuchInstallation = () =>
  new Response(
    JSON.stringify({
      _tag: 'NotFound',
      message: 'This deployment serves no such installation.',
      hint: 'Leave out the x-notrecode-installation header, or ask the owner for the installation name.',
    }),
    { status: 404, headers: { 'content-type': 'application/json' } },
  )

export { RelayRoom } from './relay-object.ts'

const rendezvousOf = (request: Request) => /^\/v1\/rendezvous\/([A-Za-z0-9_-]{16,64})$/.exec(new URL(request.url).pathname)?.[1]

/**
 * Routes `/v1/rendezvous/<id>` to that rendezvous' relay room (when the `RELAY` binding exists), and every other request
 * to its installation's Durable Object; auth happens inside, per request. Each route is counted per address first, and
 * only a served installation's object is ever created or woken.
 */
export default {
  fetch: async (request: Request, env: WorkerEnv): Promise<Response> => {
    const rendezvous = rendezvousOf(request)
    if (rendezvous !== undefined && env.RELAY !== undefined) {
      const refused = await roomGate(request, env.ROOM_THROTTLE)
      if (refused !== undefined) return refused
      return env.RELAY.getByName(rendezvous).fetch(request)
    }
    const refused = await requestGate(request, env.REQUEST_THROTTLE)
    if (refused !== undefined) return refused
    const installation = installationOf(request, env)
    if (installation === undefined) return noSuchInstallation()
    return env.THREADS.getByName(installation).fetch(request)
  },
}
