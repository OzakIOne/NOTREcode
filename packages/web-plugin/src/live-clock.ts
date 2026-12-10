import { Clock, Effect, Stream } from 'effect'

/**
 * The page's live timers' tick: the next wall-clock second, each second. Every view that measures a running thing with
 * `TextKit.elapsed` from this tick shows the same value for the same start at the same moment, whenever it mounted.
 * The first value is the moment it starts, so a timer never waits a blank second for its first tick.
 */
export const wallSeconds: Stream.Stream<number> = Stream.concat(
  Stream.fromEffect(Clock.currentTimeMillis),
  Stream.fromEffectRepeat(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const next = now - (now % 1_000) + 1_000
      yield* Effect.sleep(next - now)
      return next
    }),
  ),
)
