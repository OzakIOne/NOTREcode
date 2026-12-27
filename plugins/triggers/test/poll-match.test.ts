import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { Clock, Effect, Queue, Ref, type Schema, Stream } from 'effect'
import { type SourceEvent, triggersCreate, triggersList, triggersSource } from '../src/index.ts'
import { expandWake } from '../src/wake.ts'
import { as, boot, type Recorded, scratch, status } from './harness.ts'

/**
 * A poll with `match` waits for an output, not for any change. `wake.me` used to drop the pattern, so a wait for a verdict
 * woke its agent at the first progress line (twice on 2026-12-24).
 */

const setup = Effect.gen(function* () {
  const { db } = yield* scratch
  const calls = yield* Ref.make<ReadonlyArray<Recorded>>([])

  return yield* boot({ db, calls })
})

/** Every look that saw another value, as `fires` or `keeps still`: a value nobody is woken for still moves the bookmark. */
const looks = (kernel: KernelShape, config: typeof Schema.Json.Type) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<SourceEvent>()
    const createdAt = yield* Clock.currentTimeMillis
    yield* Effect.forkScoped(
      Stream.runForEach(kernel.stream(triggersSource, { triggerId: 'probe', type: 'poll', config, cursor: null, createdAt }), event =>
        Queue.offer(queue, event),
      ),
    )
    const next = Effect.map(Queue.take(queue), event => (event.checkpoint === true ? 'keeps still' : 'fires'))

    return { next, after: (value: typeof Schema.Json.Type) => Effect.andThen(Ref.set(status, value), next) }
  })

describe('a poll with a pattern', () => {
  it.live('fires when the value starts to match, once, and again only after it stopped matching', () =>
    Effect.gen(function* () {
      const kernel = yield* setup
      yield* Ref.set(status, 'queued')
      const look = yield* looks(kernel, { operation: 'fixture.status', every: '10 millis', match: 'pushed|refused' })

      assert.strictEqual(yield* look.next, 'keeps still')
      assert.strictEqual(yield* look.after('running'), 'keeps still')
      assert.strictEqual(yield* look.after('pushed at 10:01'), 'fires')
      assert.strictEqual(yield* look.after('pushed at 10:01, 3 behind'), 'keeps still')
      assert.strictEqual(yield* look.after('queued again'), 'keeps still')
      assert.strictEqual(yield* look.after('refused'), 'fires')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('fires at the first look when the answer is already there', () =>
    Effect.gen(function* () {
      const kernel = yield* setup
      yield* Ref.set(status, { state: 'MERGED' })
      const look = yield* looks(kernel, { operation: 'fixture.status', every: '10 millis', match: '"MERGED"' })

      assert.strictEqual(yield* look.next, 'fires')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('tests a command on what it prints, the spaces of its JSON included', () =>
    Effect.gen(function* () {
      const kernel = yield* setup
      const look = yield* looks(kernel, { command: `printf '%s' '{"status": "done"}'`, every: '10 millis', match: '"status": "done"' })

      assert.strictEqual(yield* look.next, 'fires')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('is refused with a pattern that cannot run', () =>
    Effect.gen(function* () {
      const kernel = yield* setup
      const source = { type: 'poll', config: { command: 'date', match: '^(?!wait)' } }
      const refused = yield* Effect.flip(
        as(kernel.invoke(triggersCreate, { name: 'verdict', source, action: { _tag: 'Invoke', operation: 'fixture.record', input: { note: 'x' } } })),
      )

      assert.strictEqual(refused._tag, 'InvalidTrigger')
      assert.include(refused.message, 'match: /^(?!wait)/ cannot run')
      assert.deepStrictEqual(yield* kernel.invoke(triggersList, {}), [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('wake.me with a pattern', () => {
  it('keeps it on a poll, which then waits once', () => {
    const expanded = expandWake({ on: 'poll', target: 'landq status', match: 'pushed' }, 't1')
    assert.deepInclude(expanded._tag === 'Spec' ? expanded.spec : expanded, {
      source: { type: 'poll', config: { command: 'landq status', every: '1m', match: 'pushed' } },
      once: true,
    })
    const standing = expandWake({ on: 'poll', target: 'landq status', match: 'pushed', once: false }, 't1')
    assert.deepInclude(standing._tag === 'Spec' ? standing.spec : standing, { once: false })
  })

  it.each(['timer', 'cron', 'run', 'landing', 'tests', 'event', 'script', 'pr', 'webhook'] as const)('is refused on %s, which has no text to test', on => {
    const expanded = expandWake({ on, target: 'x', match: 'pushed' }, 't1')
    assert.deepInclude(expanded, { _tag: 'Invalid', message: `wake on ${on} cannot use match` })
  })
})
