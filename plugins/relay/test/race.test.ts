import { assert, describe, it } from '@effect/vitest'
import { Data, Deferred, Duration, Effect, Exit, Fiber, Ref, Scope } from 'effect'
import type { Carrier, CarrierPath } from '@notrecode/runtime-contracts/relay-carrier'
import { raceCarriers } from '../src/race.ts'

/**
 * The path ladder's race as a contract, over carriers whose dial is a real scoped resource: the first established
 * carrier wins, every loser's scope is closed (interrupted mid-dial or connected too late), a failed direct candidate
 * starts the next one early, and only the fallback's error reaches the caller. The iroh and relay carriers run through
 * the same combinator in `plugins/carrier-iroh/test/race.test.ts`.
 */

class DialFailed extends Data.TaggedError('DialFailed')<{ readonly kind: string }> {}

const carrierOn = (kind: CarrierPath['kind']): Carrier => ({ path: { kind, via: kind }, receive: Effect.never, send: () => Effect.void })

/** A dial that holds a resource for its scope: `opened` / `closed` count, `released` resolves once the race let it go. */
const tracked = Effect.gen(function* () {
  const opened = yield* Ref.make(0)
  const closed = yield* Ref.make(0)
  const released = yield* Deferred.make<void>()

  const resource = Effect.acquireRelease(
    Ref.update(opened, n => n + 1),
    () =>
      Effect.andThen(
        Ref.update(closed, n => n + 1),
        Deferred.succeed(released, undefined),
      ),
  )
  return { opened, closed, released, resource }
})

describe('raceCarriers', () => {
  it.effect('takes the first established carrier and closes a loser interrupted mid-dial', () =>
    Effect.gen(function* () {
      const iroh = yield* tracked
      const relay = yield* tracked
      const scope = yield* Scope.make()
      // The direct dial connects once the fallback has opened its socket, so the loser is mid-dial and not unborn.
      const dialing = yield* Deferred.make<void>()
      const fiber = yield* raceCarriers({
        direct: [{ kind: 'iroh', headStart: Duration.zero, dial: Effect.as(Effect.andThen(iroh.resource, Deferred.await(dialing)), carrierOn('iroh-direct')) }],
        // Started at once and never connects: it must be interrupted and its socket released once iroh wins.
        fallback: {
          kind: 'relay',
          headStart: Duration.zero,
          dial: Effect.andThen(relay.resource, Effect.andThen(Deferred.succeed(dialing, undefined), Effect.never)),
        },
      }).pipe(Scope.provide(scope), Effect.forkChild)
      const carrier = yield* Fiber.join(fiber)
      assert.strictEqual(carrier.path.kind, 'iroh-direct')
      // The caller's scope is still open: only the race itself can release the loser.
      yield* Deferred.await(relay.released)
      assert.deepStrictEqual([yield* Ref.get(relay.opened), yield* Ref.get(relay.closed)], [1, 1], 'the losing relay socket is closed')
      assert.deepStrictEqual([yield* Ref.get(iroh.opened), yield* Ref.get(iroh.closed)], [1, 0], 'the winner stays open in the caller scope')
      yield* Scope.close(scope, Exit.void)
      assert.strictEqual(yield* Ref.get(iroh.closed), 1, 'and closes with it')
    }),
  )

  it.effect('closes a carrier that connects after the winner', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const late = yield* tracked
        const release = yield* Deferred.make<void>()
        const carrier = yield* raceCarriers({
          // Uninterruptible once started: it connects after the relay won, and must be closed instead of leaking.
          direct: [
            {
              kind: 'iroh',
              headStart: Duration.zero,
              dial: Effect.uninterruptible(Effect.as(Effect.andThen(late.resource, Deferred.await(release)), carrierOn('iroh-direct'))),
            },
          ],
          // The relay connects first; the release it forks runs only after this fiber recorded the relay as the winner.
          fallback: { kind: 'relay', headStart: Duration.zero, dial: Effect.as(Effect.forkDetach(Deferred.succeed(release, undefined)), carrierOn('relay')) },
        })
        assert.strictEqual(carrier.path.kind, 'relay')
        // Still inside the caller's scope: only the race itself can release it.
        yield* Deferred.await(late.released)
        assert.deepStrictEqual([yield* Ref.get(late.opened), yield* Ref.get(late.closed)], [1, 1])
      }),
    ),
  )

  it.effect('starts the relay at once when every direct candidate failed, without waiting its head start', () =>
    Effect.gen(function* () {
      const carrier = yield* raceCarriers({
        direct: [{ kind: 'iroh', headStart: Duration.zero, dial: Effect.fail(new DialFailed({ kind: 'iroh' })) }],
        fallback: { kind: 'relay', headStart: Duration.hours(1), dial: Effect.succeed(carrierOn('relay')) },
      }).pipe(Effect.scoped)
      // No clock adjustment: an hour-long head start would hang this test if the failure did not start the relay.
      assert.strictEqual(carrier.path.kind, 'relay')
    }),
  )

  it.effect("fails with the fallback's own error when every candidate failed", () =>
    Effect.gen(function* () {
      const exit = yield* raceCarriers({
        direct: [{ kind: 'iroh', headStart: Duration.zero, dial: Effect.fail(new DialFailed({ kind: 'iroh' })) }],
        fallback: { kind: 'relay', headStart: Duration.zero, dial: Effect.fail(new DialFailed({ kind: 'relay' })) },
      }).pipe(Effect.scoped, Effect.exit)
      assert.isTrue(Exit.isFailure(exit))
      const error = Exit.findErrorOption(exit)
      assert.strictEqual(error._tag === 'Some' ? error.value.kind : '', 'relay')
    }),
  )

  it.effect('ends the race on a defect instead of skipping the candidate', () =>
    Effect.gen(function* () {
      const exit = yield* raceCarriers({
        direct: [{ kind: 'iroh', headStart: Duration.zero, dial: Effect.die(new Error('binding crashed')) }],
        fallback: { kind: 'relay', headStart: Duration.hours(1), dial: Effect.succeed(carrierOn('relay')) },
      }).pipe(Effect.scoped, Effect.exit)
      assert.isTrue(Exit.isFailure(exit) && Exit.hasDies(exit))
    }),
  )
})
