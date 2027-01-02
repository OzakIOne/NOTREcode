import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Cause, Deferred, Effect, Exit, Option } from 'effect'
import { messagesList } from './contracts.ts'

interface Turn {
  start: () => void
  granted: boolean
}

/** Puts a read back under its caller's interruption, out of the wait for a place. */
type Restore = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>

/** A page read under way, and the answer it hands to the reads that joined it. */
type Flight = Deferred.Deferred<Option.Option<Exit.Exit<unknown, unknown>>>

/**
 * Lets `places` reads run at once; the others wait, and the threads they wait for are served in turn. A thread that was
 * served goes behind every thread that waits now, so neither a burst on one thread nor a caller that walks over many
 * threads keeps the others waiting.
 *
 * A read that names the `page` it reads costs no second place while another read holds one for that page, and takes the
 * rows that read gets instead of reading them again (`share`): a tab drawn twice, a panel read again and a report that
 * asks for the page on screen all put one page in the line again, and each held a place a different page could have had.
 *
 * Not Effect's `PartitionedSemaphore`: that one (4.2) goes over its keys in the order they came, new ones included, before
 * it returns to a key it served. A walk over ever new threads kept the second read of an open page waiting until the walk
 * was over (20 s on the live server, 2026-12-25).
 */
const make = (options: { readonly places: number }) => {
  let free = options.places
  const waiting = new Map<string, Set<Turn>>()
  /** The page each read in line, or at work, holds a place for. */
  const pages = new Set<string>()
  /** The page each read under way is reading, until it hands its rows on. */
  const flights = new Map<string, Flight>()

  /** Hands the place of a read that ended to the thread first in line. */
  const leave = Effect.sync(() => {
    const [next] = waiting
    const [turn] = next?.[1] ?? []
    if (next === undefined || turn === undefined) {
      free += 1
      return
    }
    const [thread, turns] = next
    turns.delete(turn)
    waiting.delete(thread)
    if (turns.size > 0) waiting.set(thread, turns)
    turn.granted = true
    turn.start()
  })

  const wait = (thread: string, turn: Turn) =>
    Effect.callback<void>(resume => {
      turn.start = () => resume(Effect.void)
      const turns = waiting.get(thread) ?? new Set<Turn>()
      waiting.set(thread, turns.add(turn))

      return Effect.sync(() => {
        if (turns.delete(turn) && turns.size === 0) waiting.delete(thread)
      })
    })

  /** How many reads stand in line right now. */
  const inLine = () => {
    let reads = 0
    for (const turns of waiting.values()) reads += turns.size

    return reads
  }

  /**
   * A read's wait for a place, on a span of its own: a read that stands in line spends time that is not reading, and
   * without this span a slow page mixes the two. Only a read that has to wait opens one, and it ends when the place
   * comes, so the read keeps its own span for the reading.
   */
  const lined = (thread: string, turn: Turn) =>
    Effect.gen(function* () {
      const { participant } = yield* CurrentInvocation
      // Ahead: the reads being served and the ones in line before it; threads: those it waits with, its own included.
      const ahead = options.places - free + inLine()

      return yield* Effect.withSpan(`${messagesList.id} waits`, {
        // Identities and counts only: what the read found in line, and who asked for it.
        attributes: { thread, ahead, threads: waiting.size + (waiting.has(thread) ? 0 : 1), caller: participant.id, callerKind: participant.kind },
      })(wait(thread, turn))
    })

  /**
   * Hands a page on to the reads waiting for it, with what its read found. A read that was interrupted hands nothing on, so
   * nobody waits for a page that was never read.
   */
  const handOn = (page: string, answer: Flight, exit: Exit.Exit<unknown, unknown>) =>
    Effect.sync(() => {
      flights.delete(page)
      const interrupted = Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
      Deferred.doneUnsafe(answer, Effect.succeed(interrupted ? Option.none() : Option.some(exit)))
    })

  /**
   * Reads `page` once for every caller that asks for it while it is being read. The callers that join take the answer of
   * the read under way, not a page of their own: nothing is kept after it ended, so the next caller reads anew.
   */
  const share = <A, E>(page: string, read: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.suspend(() => {
      const ahead = flights.get(page)
      if (ahead !== undefined)
        return Effect.flatMap(Deferred.await(ahead), answer =>
          Option.match(answer, {
            // The read ahead was interrupted: this caller reads the page, or joins the read that does.
            onNone: () => share(page, read),
            onSome: exit =>
              Exit.isSuccess(exit)
                ? // SAFETY: the flight holds the exit of the read this caller joined, which answers `A`.
                  Effect.succeed(exit.value as A)
                : // SAFETY: that read failed with `E`, the error this caller's own read of the same page takes.
                  Effect.failCause(exit.cause as Cause.Cause<E>),
          }),
        )

      const answer: Flight = Deferred.makeUnsafe<Option.Option<Exit.Exit<unknown, unknown>>>()
      flights.set(page, answer)

      return Effect.uninterruptibleMask(restore =>
        restore(read).pipe(
          Effect.exit,
          Effect.flatMap(exit =>
            // Handed on before this caller's own interruption goes on, so a read that ends hands its page to the reads
            // waiting for it instead of leaving them waiting for one that will never come.
            handOn(page, answer, exit).pipe(Effect.andThen(Exit.isSuccess(exit) ? Effect.succeed(exit.value) : Effect.failCause(exit.cause))),
          ),
        ),
      )
    })

  /** Runs a read that has a place now, or once the thread before it in line leaves. */
  const admit = <A, E, R>(thread: string, restore: Restore, effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const run = Effect.ensuring(restore(effect), leave)
      if (free > 0) {
        free -= 1
        return run
      }
      const turn: Turn = { start: () => undefined, granted: false }
      // A read stopped in the moment it gets its place gives the place on.
      const entered = Effect.onExit(restore(lined(thread, turn)), exit => (Exit.isFailure(exit) && turn.granted ? leave : Effect.void))

      return Effect.andThen(entered, run)
    })

  return {
    /**
     * Runs a read of `thread` once it has a place. A read of the `page` another read holds a place for takes none of its
     * own: it is the same page in memory, and it takes the rows of that read (`share`) rather than reading them again.
     */
    read:
      (thread: string, page?: string) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Effect.suspend(() => {
          if (page !== undefined) {
            if (pages.has(page)) return effect
            pages.add(page)
          }
          const release = page === undefined ? Effect.void : Effect.sync(() => pages.delete(page))

          return Effect.uninterruptibleMask(restore => admit(thread, restore, effect)).pipe(Effect.ensuring(release))
        }),
    share,
  }
}

export const PageTurns = { make }
