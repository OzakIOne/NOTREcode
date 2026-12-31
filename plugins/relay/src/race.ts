import { Cause, Deferred, Duration, Effect, Exit, Ref, Scope } from 'effect'
import type { Carrier } from '@notrecode/runtime-contracts/relay-carrier'

/**
 * One way to reach the peer the race may take: its label for the span and log, how long it waits behind the race's
 * start, and the dial that ends once the carrier is established (a relay WebSocket open, an iroh connection made).
 */
export interface CarrierCandidate<E, R> {
  readonly kind: string
  readonly headStart: Duration.Input
  readonly dial: Effect.Effect<Carrier, E, R | Scope.Scope>
}

/**
 * The happy-eyeballs head starts of the path ladder: LAN direct at once, iroh 250 ms later, the relay after 1.5 s. A
 * candidate also starts as soon as every one before it failed, so a missing iroh binding costs the relay no wait.
 */
export const defaultHeadStarts = { lan: Duration.zero, iroh: Duration.millis(250), relay: Duration.millis(1_500) } as const

/**
 * Dials the direct candidates and the fallback with their head starts and keeps the first carrier established: the
 * losers are interrupted as soon as it is known and every scope they opened (a socket, an iroh endpoint) is closed in
 * the background, a carrier that connects after the winner too; the caller's scope waits for that cleanup when it closes,
 * so nothing outlives it. The winner's resources live in the caller's scope. A direct
 * candidate that fails is logged and lost; the race fails only when every candidate did, with the fallback's own error
 * (the relay, the path that always applies and whose hint a person can act on). A defect in any candidate ends the race
 * with it, never a skip.
 */
export const raceCarriers = <D, E, R>(options: {
  /** Richest first: LAN direct, then iroh. */
  readonly direct: ReadonlyArray<CarrierCandidate<D, R>>
  readonly fallback: CarrierCandidate<E, R>
}): Effect.Effect<Carrier, E, R | Scope.Scope> =>
  Effect.gen(function* () {
    if (options.direct.length === 0) return yield* options.fallback.dial
    const outer = yield* Effect.scope
    const won = yield* Deferred.make<Carrier, E>()
    const fallbackFailed = yield* Deferred.make<Cause.Cause<E>>()
    /** Each candidate with the signal its failure sends: a later candidate starts early once all before it failed. */
    const directs = yield* Effect.forEach(options.direct, candidate => Effect.map(Deferred.make<void>(), failed => ({ candidate, failed })))
    const total = directs.length + 1
    const settled = yield* Ref.make(0)
    const lost = Effect.gen(function* () {
      const count = yield* Ref.updateAndGet(settled, n => n + 1)
      if (count === total) yield* Deferred.failCause(won, yield* Deferred.await(fallbackFailed))
    })

    const attempt = <F>(
      candidate: CarrierCandidate<F, R>,
      earlier: ReadonlyArray<Deferred.Deferred<void>>,
      failed: (cause: Cause.Cause<F>) => Effect.Effect<void>,
    ) =>
      Effect.gen(function* () {
        // The first candidate has nobody before it, so it starts at once whatever its head start says.
        yield* Effect.raceFirst(Effect.sleep(candidate.headStart), Effect.forEach(earlier, Deferred.await, { discard: true }))
        yield* Effect.uninterruptibleMask(restore =>
          Effect.gen(function* () {
            const scope = yield* Scope.fork(outer, 'sequential')
            const exit = yield* Effect.exit(restore(Scope.provide(candidate.dial, scope)))
            if (Exit.isSuccess(exit)) {
              const first = yield* Deferred.succeed(won, exit.value)
              if (!first) yield* Scope.close(scope, Exit.void)
              return
            }
            yield* Scope.close(scope, exit)
            if (Cause.hasInterruptsOnly(exit.cause)) return
            if (Cause.hasDies(exit.cause)) return yield* Deferred.failCause(won, Cause.die(Cause.squash(exit.cause)))
            yield* Effect.logDebug('relay carrier candidate lost', { kind: candidate.kind, reason: Cause.pretty(exit.cause).split('\n')[0] ?? '' })
            yield* failed(exit.cause)
            yield* lost
          }),
        )
      })

    const signals = directs.map(each => each.failed)
    const fibers = yield* Effect.forEach(
      [
        ...directs.map((entry, index) => attempt(entry.candidate, signals.slice(0, index), () => Deferred.succeed(entry.failed, undefined))),
        attempt(options.fallback, signals, cause => Deferred.succeed(fallbackFailed, cause)),
      ],
      // Owned by the caller's scope: closing it waits for every loser's cleanup, while the winner returns at once.
      run => Effect.forkIn(run, outer),
    )
    // Losers are told to stop without waiting: an iroh endpoint closes gracefully in seconds, which a relay win must not pay.
    return yield* Deferred.await(won).pipe(Effect.ensuring(Effect.sync(() => fibers.forEach(fiber => fiber.interruptUnsafe()))))
  }).pipe(
    Effect.withSpan('relay carrier race', {
      attributes: { candidates: [...options.direct, options.fallback].map(candidate => candidate.kind).join(',') },
    }),
  )
