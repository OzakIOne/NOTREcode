import type { DurableObjectState } from '@cloudflare/workers-types'
import { contribute, definePlugin, type Plugin } from '@maocode/kernel'
import { Effect } from 'effect'
import type { SqlClient } from 'effect/sql'
import { makeWorkerApp } from '../../../src/worker-app.ts'
import { type Marker, markerKey, WaitUntilSeam, waitUntilLookup } from './contracts.ts'

/**
 * How long the tap waits before it touches storage: long enough that the response has certainly been returned, so the
 * marker can only appear if the object kept the tap's I/O context alive. This delay is the scenario, not a wait for a
 * condition: the tap must still be running when the response completes for the seam to be what saves it.
 */
const tapDelayMs = 150
const tapPlugin = (options: {
  readonly seam: WaitUntilSeam
  readonly write: (marker: Marker) => Promise<void>
  readonly responseReturned: () => boolean
}): Plugin<SqlClient.SqlClient> =>
  definePlugin({
    id: 'wait-until-fixture',
    version: '0.1.0',
    operations: [waitUntilLookup],
    setup: Effect.sync(() => [
      contribute(waitUntilLookup).impl({ name: 'lookup', run: input => Effect.succeed(input) }),
      contribute(waitUntilLookup).observe({
        name: 'marker',
        tap: event =>
          event._tag === 'Succeeded'
            ? Effect.suspend(() => {
                const work = new Promise<void>((resolve, reject) => {
                  // oxlint-disable-next-line maocode/no-wall-clock-in-tests -- the delay creates the case under test (a tap outliving its response); without it the tap finishes before the response and the proof says nothing
                  setTimeout(() => {
                    const marker = { ...event.output, afterResponse: options.responseReturned() }
                    options.write(marker).then(resolve, reject)
                  }, tapDelayMs)
                })
                options.seam.register(work)
                return Effect.promise(() => work)
              })
            : Effect.void,
      }),
    ]),
  })

export interface WaitUntilEnv {
  readonly THREADS: { getByName(name: string): { fetch(request: Request): Promise<Response> } }
  readonly NOTRECODE_TOKEN?: string | undefined
}

/** One Durable Object: the hosted kernel, plus the `GET /marker` read this proof makes on the request after the call. */
export class WaitUntilObject {
  readonly #state: DurableObjectState
  readonly #env: WaitUntilEnv
  readonly #seam = new WaitUntilSeam()
  #app: ReturnType<typeof makeWorkerApp> | undefined
  /** Set on the response path, so a tap can record that it outlived its own response instead of the test guessing. */
  #responseReturned = false

  constructor(state: DurableObjectState, env: WaitUntilEnv) {
    this.#state = state
    this.#env = env
  }

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === '/marker') {
      const marker = await this.#state.storage.get<Marker>(markerKey)
      return Response.json({ marker: marker ?? null })
    }
    this.#app ??= makeWorkerApp({
      storage: this.#state.storage,
      token: this.#env.NOTRECODE_TOKEN ?? '',
      additionalPlugins: [
        tapPlugin({
          seam: this.#seam,
          write: marker => this.#state.storage.put(markerKey, marker),
          responseReturned: () => this.#responseReturned,
        }),
      ],
      expose: [waitUntilLookup.id],
    })
    this.#seam.open()
    const response = await this.#app.handler(request)
    // The seam under test: without this handoff, workerd cuts the tap when the response is returned.
    for (const work of await this.#seam.take()) this.#state.waitUntil(work)
    this.#responseReturned = true
    return response
  }
}

export default {
  fetch: (request: Request, env: WaitUntilEnv): Promise<Response> =>
    env.THREADS.getByName(request.headers.get('x-maocode-installation') ?? 'default').fetch(request),
}
