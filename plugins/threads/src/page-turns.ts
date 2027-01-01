import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Effect, Exit } from 'effect'
import { messagesList } from './contracts.ts'

interface Turn {
  start: () => void
  granted: boolean
}

/**
 * Lets `places` reads run at once; the others wait, and the threads they wait for are served in turn. A thread that was
 * served goes behind every thread that waits now, so neither a burst on one thread nor a caller that walks over many
 * threads keeps the others waiting.
 *
 * Not Effect's `PartitionedSemaphore`: that one (4.2) goes over its keys in the order they came, new ones included, before
 * it returns to a key it served. A walk over ever new threads kept the second read of an open page waiting until the walk
 * was over (20 s on the live server, 2026-12-25).
 */
const make = (options: { readonly places: number }) => {
  let free = options.places
  const waiting = new Map<string, Set<Turn>>()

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

  return {
    /** Runs a read of `thread` once it has a place. */
    read:
      (thread: string) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Effect.uninterruptibleMask(restore =>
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
          }),
        ),
  }
}

export const PageTurns = { make }
