import { Deferred, Effect, Exit, Option } from 'effect'
import { PullRequestRefused } from './pull-request-contracts.ts'

/** How long a caller waits for git or jj before the last known answer stands in; a read of a large repository took 0.2 s. */
const answersWithin = '1 second'

/** Repositories whose last answer is kept, the least recently answered one forgotten first. */
const keptAnswers = 200

/**
 * One read of a repository that starts git or jj, so that a program that never answers holds no page back. A caller waits
 * a second for the fresh answer; after it the last known one stands in, and a repository nobody has read yet is refused
 * as not known yet. The read goes on behind either and its answer is kept for the next caller. One read runs at a time
 * for each folder, shared by the callers that come meanwhile. A refusal is told and never kept.
 */
export const makeKnownAnswer = <A>(read: (root: string) => Effect.Effect<A, PullRequestRefused>) => {
  const known = new Map<string, A>()
  const running = new Map<string, Deferred.Deferred<A, PullRequestRefused>>()

  const keep = (root: string, answer: A) => {
    known.delete(root)
    known.set(root, answer)
    if (known.size <= keptAnswers) return
    const oldest = known.keys().next().value
    if (oldest !== undefined) known.delete(oldest)
  }

  const start = Effect.fnUntraced(function* (root: string) {
    const answer = Deferred.makeUnsafe<A, PullRequestRefused>()
    running.set(root, answer)
    // Detached: the read outlives the caller that started it, never the time limits of its own programs.
    yield* Effect.forkDetach(
      read(root).pipe(
        Effect.onExit(exit => {
          running.delete(root)
          if (Exit.isSuccess(exit)) keep(root, exit.value)

          return Deferred.done(answer, exit)
        }),
        Effect.exit,
      ),
    )

    return answer
  })

  return Effect.fnUntraced(function* (root: string) {
    const answer = running.get(root) ?? (yield* start(root))
    const fresh = yield* Deferred.await(answer).pipe(Effect.timeoutOption(answersWithin))
    if (Option.isSome(fresh)) return fresh.value
    const last = known.get(root)
    if (last !== undefined) return last

    return yield* Effect.fail(
      new PullRequestRefused({
        message: `${root} is still being read: git or jj has not answered yet.`,
        hint: 'Retry in a moment: the read goes on behind this answer.',
      }),
    )
  })
}
