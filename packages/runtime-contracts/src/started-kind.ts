import { Context, Effect } from 'effect'

const Current = Context.Reference<string | undefined>('notrecode/StartedKind', { defaultValue: () => undefined })

/**
 * Which operation starts a run of a kind. An agent that calls `runs.start` itself is asked like the operation the kind
 * names (`startOperation`); that operation asked already when it is the one that starts the run, and says so here.
 */
export class StartedKind {
  /** The operation that starts the run in this call; none where the caller calls `runs.start` itself. */
  static readonly current: Effect.Effect<string | undefined> = Current

  /** Marks the start of a run as part of `operation`, the one its kind names. */
  static readonly startedBy =
    (operation: string) =>
    <A, E, R>(start: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.provideService(start, Current, operation)
}
