import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@maocode/kernel'
import { Effect, Option, Schema, Stream } from 'effect'
import { runKind, runsGet, runsStart, runsWatch, RunStates } from '../src/index.ts'
import { RunScope } from '../src/run-scope.ts'
import { bootKernel, platform, scratch } from './fixtures.ts'

const Empty = Schema.Struct({})

/**
 * A parent that parks on a child started from outside its body: `awaitChild` waits for a run its own drive never
 * started, the way a fan-out coordinator waits for the task runs an operation launched beside it. A child started
 * through `runs.start` (`parentRunId` set) settles on the start's own drive, which is not `exclusiveAdvance`: the
 * parent only wakes if that path tells it, or it waits forever.
 */
const waiter = definePlugin({
  id: 'fixture-parent-waits',
  version: '1.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: 'fixture.waits',
      description: 'Parks on a child run started beside this one, then completes.',
      input: Empty,
      output: Empty,
      run: () =>
        Effect.gen(function* () {
          const scope = yield* RunScope
          yield* scope.awaitChild('fixture-child-run-1')
          return {}
        }),
    }),
    ...runKind({
      kind: 'fixture.instant',
      description: 'Completes at once: the child a parent waits for.',
      input: Empty,
      output: Empty,
      run: () => Effect.succeed({}),
    }),
  ]),
})

describe('a parent waiting on a child started beside it', () => {
  it.live(
    'is woken when the child settles on its own start drive',
    () =>
      Effect.gen(function* () {
        const { db } = yield* scratch
        const kernel = yield* bootKernel({ db, plugins: [waiter] })
        const parent = yield* kernel.invoke(runsStart, { kind: 'fixture.waits', input: {}, runId: 'fixture-parent-run-1' })
        assert.strictEqual(parent.state, 'waiting', 'the parent parks on the child wait before the child exists')

        const child = yield* kernel.invoke(runsStart, {
          kind: 'fixture.instant',
          input: {},
          runId: 'fixture-child-run-1',
          parentRunId: 'fixture-parent-run-1',
        })
        assert.strictEqual(child.state, 'completed', 'the child settles on this drive')

        const settled = yield* kernel.stream(runsWatch, { runId: 'fixture-parent-run-1' }).pipe(
          Stream.filter(event => event.event._tag === 'Lifecycle' && RunStates.isTerminal(event.event.state)),
          Stream.runHead,
          Effect.timeout('10 seconds'),
        )
        assert.isTrue(Option.isSome(settled), 'the parent is woken by the child it waited for, not left in `waiting`')
        const final = yield* kernel.invoke(runsGet, { runId: 'fixture-parent-run-1' })
        assert.strictEqual(final.state, 'completed')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  )
})
