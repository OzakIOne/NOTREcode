import type { DurableObjectState } from '@cloudflare/workers-types'
import { AlarmScheduler, type Wake } from './alarm-scheduler.ts'
import { makeWorkerApp, type WorkerAppOptions } from './worker-app.ts'

interface ThreadsNamespace {
  getByName(name: string): { fetch(request: Request): Promise<Response> }
}

export interface WorkerEnv {
  /** Durable Object namespace: one instance per installation, each with its own SQLite database. */
  readonly THREADS: ThreadsNamespace
  /** Durable Object namespace: one relay room per rendezvous id (`/v1/rendezvous/<id>`); stores nothing. */
  readonly RELAY?: ThreadsNamespace | undefined
  /** Bearer token every HTTP caller must present. Bind it as a secret (`secret_text`) at deploy time. */
  readonly NOTRECODE_TOKEN: string
  /** Participant id stamped into writes. Default `cloudflare-worker`. */
  readonly NOTRECODE_PARTICIPANT?: string | undefined
  /** Installation an unlabelled request belongs to. Default `default`. */
  readonly NOTRECODE_INSTALLATION?: string | undefined
  /** `1` mounts the kernel probe at `GET /probe` for rollout checks. Anything else (the default) leaves it out. */
  readonly NOTRECODE_PROBE?: string | undefined
}

type WorkerApp = ReturnType<typeof makeWorkerApp>

export interface ThreadsObjectAlarmOptions {
  /**
   * Delivers one due wake, after the alarm claimed it. This profile exposes no triggers operation yet, so the consumer
   * is supplied where the object is composed; without one, `alarm()` fails with a message naming the option rather than
   * dropping the wake.
   */
  readonly deliver?: (wake: Wake) => Promise<void>
}

/**
 * One maocode kernel per Durable Object instance, storing threads in the object's own SQLite database. A plain class
 * (no `extends DurableObject`) is enough for `fetch` and `alarm`; RPC would need the Cloudflare base class.
 */
export class ThreadsObject {
  readonly #options: Pick<WorkerAppOptions, 'storage' | 'token' | 'participantId' | 'probe'>
  readonly #deliver: ((wake: Wake) => Promise<void>) | undefined
  /**
   * The object's wake scheduler: scheduled wakes in its own storage, and the alarm that fires them. The Workers host for
   * the triggers plugin's `timer` source once a profile exposes it.
   */
  readonly alarms: AlarmScheduler
  #app: WorkerApp | undefined

  constructor(state: DurableObjectState, env: WorkerEnv, alarm: ThreadsObjectAlarmOptions = {}) {
    this.#options = {
      storage: state.storage,
      token: env.NOTRECODE_TOKEN ?? '',
      participantId: env.NOTRECODE_PARTICIPANT ?? 'cloudflare-worker',
      probe: env.NOTRECODE_PROBE === '1',
    }
    this.alarms = new AlarmScheduler(state.storage)
    this.#deliver = alarm.deliver
  }

  /** Built on the first request, inside the Durable Object's event context, so SQLite transactions are legal. */
  fetch(request: Request): Promise<Response> {
    this.#app ??= makeWorkerApp(this.#options)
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
    const claimed = await this.alarms.claim(Date.now())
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

const installationOf = (request: Request, env: WorkerEnv): string => request.headers.get('x-maocode-installation') ?? env.NOTRECODE_INSTALLATION ?? 'default'

export { RelayRoom } from './relay-object.ts'

const rendezvousOf = (request: Request) => /^\/v1\/rendezvous\/([A-Za-z0-9_-]{16,64})$/.exec(new URL(request.url).pathname)?.[1]

/**
 * Routes `/v1/rendezvous/<id>` to that rendezvous' relay room (when the `RELAY` binding exists), and every other request
 * to its installation's Durable Object; auth happens inside, per request.
 */
export default {
  fetch: (request: Request, env: WorkerEnv): Promise<Response> => {
    const rendezvous = rendezvousOf(request)
    if (rendezvous !== undefined && env.RELAY !== undefined) return env.RELAY.getByName(rendezvous).fetch(request)
    return env.THREADS.getByName(installationOf(request, env)).fetch(request)
  },
}
