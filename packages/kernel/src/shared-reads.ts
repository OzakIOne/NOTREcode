import { Deferred, Effect, Ref } from 'effect'

/** One key with a read under way. `next` is the one that starts when it ends, for everybody who arrived since. */
interface Reading<S, E> {
  readonly next: Deferred.Deferred<S, E> | undefined
}

/** How one caller reads: by itself when nothing runs for its key, or from a read it shares with the callers beside it. */
export interface SharedRead<A, S, E, R> {
  /** Names the read: callers of one key share the first one's `shared`, so all of them must pass the same read. */
  readonly key: string
  /** The read of a caller that finds its key idle. */
  readonly alone: Effect.Effect<A, E, R>
  /** The read made once for every caller that arrived while another one ran. */
  readonly shared: Effect.Effect<S, E, R>
  /** One caller's answer out of the shared read. */
  readonly answer: (shared: S) => Effect.Effect<A, E, R>
  /** The trace step of a caller that waits for the shared read, which runs in another caller's trace. Absent, none. */
  readonly waitSpan?: string
}

/**
 * Reads of one thing that arrive together cost two reads, however many callers there are, and nothing is kept once the
 * last one is answered. A caller that arrives while a read runs cannot use it: what it must see may be newer than what
 * that read saw. It waits for the next one, with everybody else who arrived meanwhile. So no caller is ever answered by a
 * read that started before it asked, and there is nothing to invalidate.
 *
 * For a read many callers ask for at once: `jj` recording one folder (14 waiting processes, 2026-12-23), the work files
 * behind each id a message names (504 lookups in an hour, 2026-12-24).
 */
export const makeSharedReads = Effect.fn('shared reads make')(function* <S, E>() {
  const readings = yield* Ref.make<ReadonlyMap<string, Reading<S, E>>>(new Map())

  /** Ends a read: the key is idle again, or the callers waiting for it are handed the next read. */
  const finish = (key: string) =>
    Ref.modify(readings, (map): readonly [Reading<S, E>['next'], ReadonlyMap<string, Reading<S, E>>] => {
      const next = map.get(key)?.next
      const after = new Map(map)
      if (next === undefined) after.delete(key)
      else after.set(key, { next: undefined })

      return [next, after]
    })

  /** Runs the reads that were asked for meanwhile, one after the other, until nobody waits. */
  const drain = Effect.fnUntraced(function* <R>(key: string, first: Reading<S, E>['next'], shared: Effect.Effect<S, E, R>) {
    let next = first
    while (next !== undefined) {
      const exit = yield* Effect.exit(shared)
      // The key moves on before the answer is out: a caller that arrives now must not join a read that ended.
      const following = yield* finish(key)
      yield* Deferred.done(next, exit)
      next = following
    }
  })

  const read = <A, R>(request: SharedRead<A, S, E, R>): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask(restore =>
      Effect.gen(function* () {
        const { key, shared } = request
        const waiting = yield* Ref.modify(readings, (map): readonly [Reading<S, E>['next'], ReadonlyMap<string, Reading<S, E>>] => {
          const reading = map.get(key)
          if (reading?.next !== undefined) return [reading.next, map]
          const next = reading === undefined ? undefined : Deferred.makeUnsafe<S, E>()

          return [next, new Map(map).set(key, { next })]
        })
        if (waiting === undefined) {
          const answer = Deferred.makeUnsafe<A, E>()
          // Detached, so a caller that goes away cuts neither its read nor the ones behind it.
          yield* Effect.forkDetach(
            Effect.gen(function* () {
              const exit = yield* Effect.exit(request.alone)
              const next = yield* finish(key)
              yield* Deferred.done(answer, exit)
              yield* drain(key, next, shared)
            }),
          )

          return yield* restore(Deferred.await(answer))
        }

        const wait = Deferred.await(waiting)

        return yield* restore(Effect.flatMap(request.waitSpan === undefined ? wait : Effect.withSpan(wait, request.waitSpan), request.answer))
      }),
    )

  /** The plain case: alone or shared, the read is the same and answers every caller as it is. */
  const same = <R>(key: string, effect: Effect.Effect<S, E, R>, waitSpan?: string) =>
    read({ key, alone: effect, shared: effect, answer: Effect.succeed, ...(waitSpan === undefined ? {} : { waitSpan }) })

  return { read, same }
})
