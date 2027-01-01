import { Kernel } from '@notrecode/kernel/kernel-service'
import { WorkSources, type SourceRow } from '@notrecode/workstream/sources'
import { Effect } from 'effect'
import { sharedList } from './contracts.ts'

/**
 * The tasks of the shared list this person holds, in the Workstreams list (`workstream.sources`, source `Shared`): the
 * same list the page shows, joined with the local work instead of beside it. A free task is nobody's yet and another
 * person's is theirs, so both stay on the Shared page; taking one is a press there, where the claim is confirmed.
 *
 * The join is the page's: one row per task, the person as its owner, its claim's end as its date, and the Shared page to
 * read more. A task handed in keeps its row, in its own word, until it is done.
 */

/** One held task as the joined list draws it: the holder's own row, never a second row for the local work it came from. */
export const heldRows = (list: typeof sharedList.output.Type, mine: string): ReadonlyArray<SourceRow> =>
  list.items.flatMap(item => {
    const claim = item.claim
    if (claim === null || item.done || claim.holder !== mine) return []
    return [
      {
        id: item.id,
        ref: `s:${item.id}`,
        title: item.title,
        state: 'active' as const,
        word: claim.state === 'handed-in' ? 'Handed in' : 'Taken',
        attention: null,
        owner: claim.holder,
        at: claim.endsAt,
        // Its date is the claim's end, so Workstreams words it as the time left rather than as the age of a change.
        dateIs: 'end' as const,
        open: null,
      },
    ]
  })

/**
 * Nothing joined yet is no rows at all, not a failure: an installation that never joined should not see a failing source
 * in Workstreams. A connection that stopped answering is a failure, so the list says so and the Shared page offers Retry.
 */
const read = Effect.gen(function* () {
  const kernel = yield* Kernel
  const list = yield* kernel.invoke(sharedList, {}).pipe(
    Effect.catchIf(
      error => error._tag === 'SharedWorkFailure' && error.notConnected === true,
      () => Effect.succeed(null),
    ),
  )
  if (list === null || list.me.name === null) return { rows: [] }

  return { rows: heldRows(list, list.me.name) }
})

/** `joined` says whether this installation has a name on a shared list: without one it holds no task, so no source shows. */
export const sharedWorkSource = (joined: Effect.Effect<boolean>) =>
  WorkSources.defineWorkSource({
    source: { id: 'shared', title: 'Shared', icon: 'users', watch: null },
    read,
    listed: joined,
  })
