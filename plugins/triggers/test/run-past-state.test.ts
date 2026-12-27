import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { runsStart, runsWatch } from '@notrecode/runs'
import { Effect, Option, Ref, Stream } from 'effect'
import { triggersSource } from '../src/index.ts'
import { boot, type Recorded, scratch } from './harness.ts'

const runId = 'child'

const booted = Effect.gen(function* () {
  const { db } = yield* scratch
  const kernel = yield* boot({ db, calls: yield* Ref.make<ReadonlyArray<Recorded>>([]) })
  yield* kernel.invoke(runsStart, { kind: 'fixture.await', input: { event: 'go' }, runId })

  return kernel
})

/** Waits until the run reaches `state` and answers the first moment after it. */
const after = (kernel: KernelShape, state: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(event => event.event._tag === 'Lifecycle' && event.event.state === state),
    Stream.runHead,
    Effect.map(event => Option.getOrThrow(event).at + 1),
  )

/** The first event of a run source made at `createdAt`. */
const firstOf = (kernel: KernelShape, createdAt: number, states: ReadonlyArray<string>) =>
  kernel
    .stream(triggersSource, { triggerId: 'probe', type: 'run', config: { runIds: [runId], states }, cursor: null, createdAt })
    .pipe(Stream.runHead, Effect.map(Option.getOrThrow))

describe('a run source made after the run changed state', () => {
  it.live('passes over a state the run has left and answers at once for the one it stands in', () =>
    Effect.gen(function* () {
      const kernel = yield* booted
      const createdAt = yield* after(kernel, 'waiting')
      const first = yield* firstOf(kernel, createdAt, ['running', 'waiting'])

      assert.strictEqual(first.key, `run:${runId}:waiting`)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('answers at once for a run that has already ended', () =>
    Effect.gen(function* () {
      const kernel = yield* booted
      yield* after(kernel, 'waiting')
      yield* kernel.invokeEncoded('runs.signal', { event: 'go' })
      const createdAt = yield* after(kernel, 'completed')
      const first = yield* firstOf(kernel, createdAt, ['running', 'completed'])

      assert.strictEqual(first.key, `run:${runId}:completed`)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
