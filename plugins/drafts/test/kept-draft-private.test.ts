import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'
import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, Logger, References, Stream, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { draftsKeep, draftsKept, draftsKeptWatch } from '../src/contracts.ts'
import { draftsPlugin } from '../src/index.ts'
import { alice, bob, database, open } from './harness.ts'

/** An agent that acts for Alice: what a turn, its tools, its shell and the MCP server all call as. */
const agentOfAlice: Invocation = {
  participant: { id: 'agent:default', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } },
  scope: {},
  correlationId: 'turn',
}
const thread = 'thread-1'
const words = 'zebra-unsent-words'

const keep = (kernel: KernelShape, text: string, base: number, as: Invocation) =>
  kernel.invoke(draftsKeep, { thread, text, base, write: `${as.participant.id}-${base}` }).pipe(withInvocation(as))
const kept = (kernel: KernelShape, as: Invocation) => kernel.invoke(draftsKept, { thread }).pipe(withInvocation(as))
const firstWatched = (kernel: KernelShape, as: Invocation) => Stream.runHead(kernel.stream(draftsKeptWatch, { thread })).pipe(withInvocation(as))

describe('the kept draft is its person’s alone', () => {
  // Planted fault: without `personOnly` on an operation its call answers the agent (each of the three was tried).
  it.effect('an agent acting for the owner is refused on kept, keep and keptWatch', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([personOnlyPlugin, draftsPlugin])
      yield* keep(kernel, words, 0, alice)
      const calls = { kept: kept(kernel, agentOfAlice), keep: keep(kernel, 'from the agent', 1, agentOfAlice), keptWatch: firstWatched(kernel, agentOfAlice) }
      for (const [name, call] of Object.entries<Effect.Effect<unknown, unknown>>(calls)) {
        const exit = yield* Effect.exit(call)
        if (Exit.isSuccess(exit)) return assert.fail(`${name} answered an agent`)
        const refusal = JSON.stringify(exit.cause)
        assert.include(refusal, 'OperationDenied', name)
        assert.include(refusal, 'only a person may', name)
        assert.notInclude(refusal, words, name)
      }

      assert.strictEqual((yield* kept(kernel, alice)).text, words, 'the owner reads it, and the agent changed nothing')
    }).pipe(Effect.provide(database)),
  )

  // Planted fault: a query that leaves the participant out shows Alice's words to Bob.
  it.effect('one person never gets another person’s text, by reading, writing or watching', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([personOnlyPlugin, draftsPlugin])
      yield* keep(kernel, words, 0, alice)
      const watched = yield* open(kernel.stream(draftsKeptWatch, { thread }), bob)
      const stale = yield* keep(kernel, 'of Bob', 1, bob)
      yield* keep(kernel, `${words}, more`, 1, alice)
      yield* keep(kernel, 'of Bob', 0, bob)

      assert.notInclude(JSON.stringify([yield* kept(kernel, bob), stale, watched.first, yield* watched.next]), words)
      assert.strictEqual((yield* kept(kernel, alice)).text, `${words}, more`)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  // Planted faults: the default message of the length check, and a decode error passed on as it is, both quote the text.
  it.effect('its words are in no span, no log line and no error', () =>
    Effect.gen(function* () {
      const told: Array<string> = []
      let spans = 0
      const tracer = Tracer.make({
        span: options => {
          const span = new Tracer.NativeSpan(options)
          const { attribute, event, end } = { attribute: span.attribute.bind(span), event: span.event.bind(span), end: span.end.bind(span) }
          spans += 1
          told.push(`span ${options.name}`)
          span.attribute = (key, value) => {
            told.push(`${options.name} ${key}: ${String(value)}`)
            attribute(key, value)
          }
          span.event = (name, at, attributes) => {
            told.push(`${options.name} ${name}: ${JSON.stringify(attributes)}`)
            event(name, at, attributes)
          }
          span.end = (at, exit) => {
            if (Exit.isFailure(exit)) told.push(`${options.name} failed: ${Cause.pretty(exit.cause)} ${JSON.stringify(exit.cause)}`)
            end(at, exit)
          }
          return span
        },
      })
      const logger = Logger.make<unknown, void>(line => {
        told.push(`log ${JSON.stringify(line.message)} ${Cause.pretty(line.cause)}`)
      })
      const fails = <A, E, R>(call: Effect.Effect<A, E, R>, reason: string) =>
        Effect.gen(function* () {
          const exit = yield* Effect.exit(call)
          if (Exit.isSuccess(exit)) return assert.fail(`expected a failure: ${reason}`)
          const error = `${Cause.pretty(exit.cause)} ${JSON.stringify(exit.cause)}`
          assert.include(error, reason)
          told.push(error)
        })

      yield* Effect.gen(function* () {
        const kernel = yield* makeKernelWithBus([personOnlyPlugin, draftsPlugin])
        const sql = yield* SqlClient.SqlClient
        yield* keep(kernel, words, 0, alice)
        yield* kept(kernel, alice)
        yield* firstWatched(kernel, alice)
        yield* keep(kernel, `${words} stale`, 0, { ...alice, participant: { ...alice.participant, id: 'carol' } })
        yield* fails(keep(kernel, words, 1, agentOfAlice), 'only a person may')
        // Every transport decodes a call here.
        const tooLong = { thread, text: words.repeat(20_000), base: 1, write: 'w' }
        yield* fails(kernel.invokeEncoded(draftsKeep.id, tooLong).pipe(withInvocation(alice)), 'characters are kept')
        // A row another version wrote: the column that does not decode sits beside the words.
        yield* sql`UPDATE draft_kept SET emptied = ${words}`
        yield* fails(kept(kernel, alice), 'a form this version does not read')
        yield* sql`DROP TABLE draft_kept`
        yield* fails(keep(kernel, words, 1, alice), 'DraftStorageFailure')
      }).pipe(
        Effect.provideService(Tracer.Tracer, tracer),
        Effect.provideService(References.MinimumLogLevel, 'All'),
        Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
      )

      assert.isAbove(spans, 0, 'the calls were traced')
      assert.deepStrictEqual(
        told.filter(line => line.includes(words)),
        [],
      )
    }).pipe(Effect.provide(database)),
  )
})
