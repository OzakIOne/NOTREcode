import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Context, Effect } from 'effect'

const Current = Context.Reference<string | undefined>('notrecode/AskedAddress', { defaultValue: () => undefined })

/**
 * A call that writes into a thread, made as part of an operation that already asked about that thread, or as a turn's
 * own post into the thread it works in. It holds for this one operation on this one thread, so nothing the call starts
 * goes unasked with it.
 */
export class AskedAddress {
  /** Whether this call to `operation` on `thread` is such a part. */
  static readonly covers = (operation: string, thread: string): Effect.Effect<boolean> => Effect.map(Current, asked => asked === `${operation} ${thread}`)

  static readonly partOf =
    (operation: string, thread: string) =>
    <A, E, R>(call: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.provideService(call, Current, `${operation} ${thread}`)

  /**
   * What the server itself writes for a turn into the very thread it works in: a question's row, a review's card, a
   * helper's result. Into any other thread it is an ordinary call.
   */
  static readonly ownRow =
    (operation: string, thread: string) =>
    <A, E, R>(call: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.flatMap(CurrentInvocation, ({ scope }) => (scope.thread === thread ? AskedAddress.partOf(operation, thread)(call) : call))
}
