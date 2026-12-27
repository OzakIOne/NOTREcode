import { Kernel } from '@notrecode/kernel/kernel-service'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Clock, Effect, Exit, Option, Result, Schema } from 'effect'
import type { KeptStore } from './kept-store.ts'

/**
 * Unsent text goes with its thread, however the deletion ends. A `threads.purge` of several threads can fail after it
 * deleted some, and a server can stop before the purge answers: neither says which threads are gone. So the threads are
 * noted before the purge starts, and each note is settled by what became of its thread, at the latest at the next start.
 */

/** What is read of `threads.purge`, whose contract lives above this plugin. */
export const decodeAsked = Schema.decodeUnknownOption(Schema.Struct({ threads: Schema.Array(Schema.String) }))
const decodePurged = Schema.decodeUnknownOption(Schema.Struct({ purged: Schema.Array(Schema.String) }))
const isNotFound = Schema.is(Schema.Struct({ _tag: Schema.Literal('OperationFailed'), error: Schema.Struct({ _tag: Schema.Literal('ThreadNotFound') }) }))

const cleaner: Participant = { id: 'drafts:kept-purge', kind: 'service' }

/** Whether a thread still exists; `unknown` when nobody could say, and then its note stays. */
const fateOf = (thread: string) =>
  Effect.gen(function* () {
    const answer = yield* Effect.result((yield* Kernel).invokeEncoded('threads.get', { thread }))
    if (Result.isSuccess(answer)) return 'there' as const

    return isNotFound(answer.failure) ? ('gone' as const) : ('unknown' as const)
  }).pipe(withInvocation({ participant: cleaner, scope: {}, correlationId: 'drafts:kept-purge' }))

/** Removes the unsent text of the threads that are gone, and forgets the note of those that stayed. */
export const settle = (kept: KeptStore, input: { readonly threads: ReadonlyArray<string>; readonly gone: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis
    // What the purge named needs no look, so a read that fails below does not keep its text.
    yield* kept.purge({ threads: input.gone, at })
    const open = input.threads.filter(thread => !input.gone.includes(thread))
    const fates = yield* Effect.forEach(open, thread => Effect.map(fateOf(thread), fate => ({ thread, fate })), { concurrency: 4 })
    yield* kept.purge({ threads: fates.filter(each => each.fate === 'gone').map(each => each.thread), at })
    yield* kept.settled(fates.filter(each => each.fate === 'there').map(each => each.thread))
  }).pipe(
    Effect.catch(error => Effect.logWarning(`drafts: the unsent text of deleted threads is still stored; the next server start removes it (${error.message})`)),
  )

/** Runs a `threads.purge` between its notes and their settling, which also happens when it fails or is interrupted. */
export const purgeWithDrafts = Effect.fn('drafts kept follow purge')(function* <A, E, R>(
  kept: KeptStore,
  threads: ReadonlyArray<string>,
  purge: Effect.Effect<A, E, R>,
) {
  // A note that cannot be written must not keep the person from deleting: the settling below still runs.
  yield* kept
    .purging(threads)
    .pipe(Effect.catch(error => Effect.logWarning(`drafts: a deletion that stops half way may leave unsent text stored (${error.message})`)))

  return yield* purge.pipe(
    Effect.onExit(exit => {
      const purged = Exit.isSuccess(exit) ? decodePurged(exit.value) : Option.none()

      return settle(kept, { threads, gone: Option.match(purged, { onNone: () => [], onSome: output => output.purged }) })
    }),
  )
})
