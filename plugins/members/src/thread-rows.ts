import { contributeEach, type EachContribution } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Invocation } from '@notrecode/kernel/invocation'
import type { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Schema, Stream } from 'effect'

/** What the members guards already know how to answer (`makeAccess`): this file decides nothing on its own. */
export interface ThreadReadsOptions {
  /** Whether nothing is narrowed for this caller: an owner, no organization, or a server job that acts for nobody. */
  readonly readsAll: (invocation: Invocation) => Effect.Effect<boolean, never, Kernel>
  readonly isGuest: (invocation: Invocation) => boolean
  /** Of these threads, the ones the caller reads: the rule behind `threads.list`. */
  readonly readableIds: (threads: ReadonlyArray<string>) => Effect.Effect<ReadonlySet<string>, never, Kernel>
  /** The thread a run belongs to: `null` when it has none, `undefined` when there is no such run. */
  readonly threadOfRun: (run: string) => Effect.Effect<string | null | undefined, unknown, Kernel>
  /** One element each time a right is given or taken. */
  readonly rightsChanged: Stream.Stream<void>
  readonly asLookup: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  /** The person a call is made for, by id. */
  readonly subjectOf: (invocation: Invocation) => string
  /** Whether the caller's role reads what belongs to a project and to no thread of it; `null` is the installation. */
  readonly readsProject: (project: string | null) => Effect.Effect<boolean, never, Kernel>
  /** Whether the caller may read what the thread's tools were asked and answered (D24). */
  readonly approvesIn: (thread: string) => Effect.Effect<boolean, never, Kernel>
  /** Whether the caller runs the organization that holds what belongs to no thread. */
  readonly administers: Effect.Effect<boolean, never, Kernel>
  /** Whether an organization decides who reads what; true too when that cannot be told. */
  readonly organized: Effect.Effect<boolean, never, Kernel>
}

/** Keeps the fields a check does not read, so a filtered answer is the answer it was given. */
export const rest = [Schema.Record(Schema.String, Schema.Unknown)] as const

/**
 * Narrows what an operation that answers once says, for whoever a check applies to: `answer` runs it, as often as it has
 * to, and says what is left. An answer that cannot be read back ends the call rather than leave whole. `cuts` names what
 * it takes out: rows of threads the caller does not read, or only words in rows that everybody still gets.
 */
export const answering = <A, I>(
  options: Pick<ThreadReadsOptions, 'readsAll'>,
  operation: string,
  input: Schema.Codec<I, unknown>,
  output: Schema.Codec<A, unknown>,
  answer: (run: (asked: I) => Effect.Effect<A, unknown, Kernel>, asked: I) => Effect.Effect<unknown, unknown, Kernel>,
  cuts: 'filter' | 'words' = 'filter',
): EachContribution =>
  contributeEach({
    select: ({ id }) => id === operation,
    build: () => ({
      phase: 'around',
      name: `${cuts}-${operation}`,
      band: 'policy',
      wrap: next => given =>
        Effect.gen(function* () {
          const opened = (value: typeof given) => {
            const once = next(value)
            return Stream.isStream(once) ? Effect.die(`${operation} answers once`) : once
          }
          if (yield* options.readsAll(yield* CurrentInvocation)) return yield* opened(given)
          const asked = yield* Schema.decodeUnknownEffect(input)(given).pipe(Effect.orDie)

          return yield* answer(value => Effect.flatMap(opened(value), said => Schema.decodeUnknownEffect(output)(said).pipe(Effect.orDie)), asked)
        }),
    }),
  })

/** The same for one question: `map` takes the rows out, and `ask` may ask for more than the caller did, to be cut after. */
export const narrowed = <A, I>(
  options: Pick<ThreadReadsOptions, 'readsAll'>,
  operation: string,
  input: Schema.Codec<I, unknown>,
  output: Schema.Codec<A, unknown>,
  map: (answer: A, asked: I) => Effect.Effect<unknown, unknown, Kernel>,
  ask: (asked: I) => I = asked => asked,
  cuts: 'filter' | 'words' = 'filter',
): EachContribution =>
  answering(options, operation, input, output, (run, asked) => Effect.flatMap(run(ask(asked)), answer => Effect.orDie(map(answer, asked))), cuts)
