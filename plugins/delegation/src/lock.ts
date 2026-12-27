import { Effect, Semaphore } from 'effect'

/**
 * One effect at a time per key, for the calls whose counting and writing are one step: two `agent.delegate` calls from one
 * coordinator at once would both read the count before either wrote a row, and both pass a limit the other was about to
 * fill. Keyed by the coordinator, so two threads that delegate side by side never wait for each other.
 *
 * The permit is taken and released by `Semaphore.withPermits`: it releases only what it took, so a call interrupted while
 * it waits releases nothing. Taking the permit by hand and releasing it in an `ensuring` did release one that was never
 * had, and two calls that came later then ran together. An entry is dropped once no call holds or waits for it, so the map
 * keeps one per busy key and nothing per key that ever ran.
 */
export const keyedLock = () => {
  const locks = new Map<string, { readonly permit: Semaphore.Semaphore; callers: number }>()

  const hold = <A, E, R>(key: string, call: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      const entry = locks.get(key) ?? { permit: Semaphore.makeUnsafe(1), callers: 0 }
      entry.callers += 1
      locks.set(key, entry)

      return call.pipe(
        entry.permit.withPermits(1),
        Effect.ensuring(
          Effect.sync(() => {
            entry.callers -= 1
            if (entry.callers === 0) locks.delete(key)
          }),
        ),
      )
    })

  return { hold, keys: () => locks.size }
}
