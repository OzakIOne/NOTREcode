import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker } from '../src/build-worker.ts'

/** A wake the fixture last handed over, in attempt order: accepted into `delivered`, refused into `refused`. */
const Attempt = Schema.Struct({ id: Schema.String, thread: Schema.String, at: Schema.Number })
/** A wake as the object still lists it: `firedAt` is the instant an alarm claimed it, `null` while it is pending. */
const Wake = Schema.Struct({
  id: Schema.String,
  at: Schema.Number,
  thread: Schema.String,
  payload: Schema.optionalKey(Schema.Json),
  firedAt: Schema.NullOr(Schema.Number),
})
const Ticked = Schema.Struct({
  error: Schema.NullOr(Schema.String),
  delivered: Schema.Array(Attempt),
  refused: Schema.Array(Attempt),
  wakes: Schema.Array(Wake),
  alarmAt: Schema.NullOr(Schema.Number),
})
const Queued = Schema.Struct({ wakes: Schema.Array(Wake), alarmAt: Schema.NullOr(Schema.Number) })

const decodeTicked = Schema.decodeUnknownEffect(Ticked)
const decodeQueued = Schema.decodeUnknownEffect(Queued)

const ids = (attempts: ReadonlyArray<typeof Attempt.Type>) => attempts.map(attempt => attempt.id)

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

/** Starts the prebuilt bundle in local workerd (Miniflare) with Durable Object SQLite persisted to `persist`. */
const withWorkerd = <A, E>(options: { readonly config: string; readonly persist: string }, use: (worker: DevWorker) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const worker = await unstable_startWorker({
        config: options.config,
        dev: { server: { port: 0 }, inspector: false, persist: options.persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
      })
      await worker.ready
      return worker
    }),
    use,
    worker => Effect.promise(() => worker.dispose()),
  )

const request = (worker: DevWorker, method: string, path: string, body?: Schema.Json) =>
  Effect.promise(async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    const init = body === undefined ? { method, headers } : { method, headers, body: JSON.stringify(body) }
    const response = await worker.fetch(`http://maocode.local${path}`, init)
    return await response.json()
  })

/** Queues wakes that are already due at named instants; the fixture clears the alarm, so only `tick` runs `alarm()`. */
const queue = (worker: DevWorker, wakes: ReadonlyArray<{ readonly at: number; readonly thread: string; readonly payload?: Schema.Json }>) =>
  Effect.flatMap(request(worker, 'POST', '/delivery/queue', { wakes }), decodeQueued)

const tick = (worker: DevWorker) => Effect.flatMap(request(worker, 'POST', '/delivery/alarm'), decodeTicked)

/**
 * Waits until the host's clock passed `instant`, up to `attempts` polls. A wake is due at an instant on that clock and
 * nothing in this process is told when it arrives; the bound turns a wake that never comes due into a failed assertion
 * rather than a hang.
 */
const pastDue = (instant: number, attempts = 200) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < attempts; attempt++) {
      // oxlint-disable-next-line maocode/no-wall-clock-in-tests -- workerd compares a wake's instant to the host clock; no signal reaches this process
      if (Date.now() > instant) return
      // oxlint-disable-next-line maocode/no-wall-clock-in-tests -- the alarm ticks on that same host clock; the poll bound replaces a signal
      yield* Effect.sleep('25 millis')
    }
    assert.fail(`the wakes were not due after ${attempts} polls`)
  })

describe('Cloudflare profile: one failed wake delivery does not strand its siblings', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'delivers and settles the sibling of a refused wake, leaves the refused one claimed and reports the count',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-alarm-delivery-' })
          const entry = yield* path.fromFileUrl(new URL('./fixtures/alarm-delivery/worker.ts', import.meta.url))
          const file = path.join(directory, 'worker.js')
          yield* bundleWorker({ entry, file, minify: true })
          const config = path.join(directory, 'wrangler.json')
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              name: 'maocode-alarm-delivery-test',
              main: 'worker.js',
              compatibility_date: '2026-11-01',
              no_bundle: true,
              durable_objects: { bindings: [{ name: 'THREADS', class_name: 'DeliveryObject' }] },
              migrations: [{ tag: 'v1', new_sqlite_classes: ['DeliveryObject'] }],
              vars: { NOTRECODE_TOKEN: 'local-test-token' },
            }),
          )
          const persist = path.join(directory, 'state')
          // A wake is due at an instant on the host's clock, so the test names those instants in wall-clock time. Two
          // milliseconds apart: both are due at the same alarm tick, and the scheduler orders equal claims oldest
          // instant first, so A is always handed over before B — the order the assertion reads.
          // oxlint-disable-next-line maocode/no-wall-clock-in-tests -- a wake is due at an instant on the host's clock
          const due = Date.now() + 1_000
          const dueB = due + 2
          const refused = { at: due, thread: 'thread-a', payload: { refuse: true } }
          const sibling = { at: dueB, thread: 'thread-b', payload: { kind: 'digest' } }

          yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const queued = yield* queue(worker, [refused, sibling])
              const [wakeA, wakeB] = queued.wakes
              assert.isDefined(wakeA, 'the refused wake is stored')
              assert.isDefined(wakeB, 'its sibling is stored')
              assert.deepStrictEqual(
                queued.wakes.map(wake => [wake.thread, wake.firedAt]),
                [
                  ['thread-a', null],
                  ['thread-b', null],
                ],
                'both wakes are pending, oldest instant first',
              )
              assert.strictEqual(queued.alarmAt, null, 'the fixture cleared the alarm, so only the tick below claims')

              yield* pastDue(dueB)

              const first = yield* tick(worker)
              assert.deepStrictEqual(ids(first.delivered), [wakeB.id], 'the sibling of the refused wake is still delivered')
              assert.deepStrictEqual(ids(first.refused), [wakeA.id], 'the refused wake was handed to the consumer exactly once')
              assert.deepStrictEqual(
                first.wakes.map(wake => [wake.thread, wake.firedAt !== null]),
                [['thread-a', true]],
                'the delivered sibling is settled; the refused wake stays claimed and listed for diagnosis',
              )
              assert.strictEqual(first.alarmAt, null, 'a claim left over from a failure does not re-arm the alarm')

              assert.isNotNull(first.error, 'the alarm reports the failure instead of swallowing it')
              assert.match(first.error, /\b1\b.*\b2\b/u, 'the error counts the failed deliveries against the claimed batch')
              assert.notInclude(first.error, wakeA.id, 'the error names no wake id')
              assert.notInclude(first.error, 'thread-a', 'the error names no thread')
              assert.notInclude(first.error, 'refuse', 'the error names no payload')

              const second = yield* tick(worker)
              assert.deepStrictEqual(ids(second.delivered), [wakeB.id], 'another alarm does not deliver the sibling twice')
              assert.deepStrictEqual(ids(second.refused), [wakeA.id], 'the claimed failure is not retried automatically')
              assert.strictEqual(second.error, null, 'a tick with nothing pending reports nothing')
              assert.deepStrictEqual(
                second.wakes.map(wake => [wake.thread, wake.firedAt !== null]),
                [['thread-a', true]],
                'the failed wake alone stays claimed, still listed for diagnosis',
              )

              const next = yield* queue(worker, [{ at: dueB, thread: 'thread-c', payload: { kind: 'reminder' } }])
              const [wakeC] = next.wakes
              assert.isDefined(wakeC, 'a later wake is still accepted after the failure')
              yield* pastDue(dueB)
              const third = yield* tick(worker)
              assert.deepStrictEqual(ids(third.delivered), [wakeB.id, wakeC.id], 'later wakes keep being delivered after the failure')
              assert.strictEqual(third.error, null, 'a clean batch does not report the earlier failure again')
              assert.deepStrictEqual(ids(third.wakes), [wakeA.id], 'the claimed failure alone stays behind')
            }),
          )
        }),
      // Justified: one bundle of the production object, one workerd boot, and up to 1 s of the host's clock until the
      // wakes are due.
      30_000,
    )
  })
})
