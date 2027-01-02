import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@notrecode/kernel/kernel'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { Effect, Layer, Tracer } from 'effect'
import { runsList, runsPlugin, runsStart } from '../src/index.ts'
import { approvalPlugin } from './fixtures.ts'

/** A fresh SQLite file per test, from a temp directory the scope removes. */
const database = temporaryDatabase('runs.sqlite')

/**
 * What the tracing plugin's `around` contribution puts around every call: the span the call annotates itself on. Kept
 * here rather than imported, so this suite reads the annotation without the trace store.
 */
const recordingTracer = () => {
  const spans: Array<Tracer.NativeSpan> = []
  const tracer = Tracer.make({
    span: options => {
      const span = new Tracer.NativeSpan(options)
      spans.push(span)
      return span
    },
  })
  return { spans, tracer }
}

const spanNamed = (spans: ReadonlyArray<Tracer.NativeSpan>, name: string) => spans.find(span => span.name === name)

describe('a runs.list answer that repeats the one before', () => {
  it.effect(
    'the call says on its span whether its answer equals the one the same query gave before',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([runsPlugin({ timerPollInterval: '1 day' }), approvalPlugin()])
        yield* kernel.invoke(runsStart, { kind: 'fixture.approval', input: {}, runId: 'parked-1' })

        /** One `runs.list` as a thread's page asks it, read back from the span the call annotated. */
        const ask = Effect.gen(function* () {
          const { spans, tracer } = recordingTracer()
          const answer = yield* kernel.invoke(runsList, { limit: 10 }).pipe(Effect.withSpan('op runs.list'), Effect.provideService(Tracer.Tracer, tracer))

          return { runs: answer.map(run => run.runId), sameAsBefore: spanNamed(spans, 'op runs.list')?.attributes.get('sameAsBefore') }
        })

        const first = yield* ask
        assert.deepStrictEqual(first.runs, ['parked-1'])
        // Nothing answered this query before, so there is no earlier answer to equal.
        assert.strictEqual(first.sameAsBefore, false)

        // Nothing changed between the two calls: the second answer is the first one.
        assert.strictEqual((yield* ask).sameAsBefore, true)

        // A run started in between is a different answer for the same query.
        yield* kernel.invoke(runsStart, { kind: 'fixture.approval', input: {}, runId: 'parked-2' })
        assert.strictEqual((yield* ask).sameAsBefore, false)
        // And that answer is now the one to compare the next with.
        assert.strictEqual((yield* ask).sameAsBefore, true)
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    // It boots a SQLite journal and starts two runs.
    15_000,
  )
})
