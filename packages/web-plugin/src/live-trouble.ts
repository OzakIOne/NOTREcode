import type { TransportClient } from '@notrecode/transport/client'
import { Effect, Option, Schema, Stream, SubscriptionRef } from 'effect'
import { Connection, KernelClient } from './client.ts'

/**
 * How the reads of one thing stand: they answer (`none`), or they have failed for a while and the views draw old rows,
 * between two tries (`waits`) or during one (`reads`).
 */
export type TroubleState = 'none' | 'waits' | 'reads'

const FailureShape = Schema.Struct({ _tag: Schema.String, by: Schema.optionalKey(Schema.String) })

/** What passes without anyone doing anything: a lost connection, no answer in time, an error inside the server. */
const passingTags: ReadonlySet<string> = new Set(['Disconnected', 'TransportError', 'InternalError', 'ReadTimedOut', 'TimeoutError'])

/** One view's reads: only its identity counts. */
type Place = Readonly<Record<never, never>>

/**
 * The lasting trouble of everything on a page that reads the same thing (a thread's subagents: one footer per turn, the
 * row above the composer, the card). Each `LiveRead` given it reports here instead of telling its own view, so one place
 * draws one line for all of them (`stale-line.ts`), and one Retry asks for all of them at once.
 *
 * Owner 2026-12-26: a server slow for three minutes drew the same red box under every turn of a thread.
 */
export class LiveTrouble {
  readonly #places: SubscriptionRef.SubscriptionRef<ReadonlyMap<Place, 'waits' | 'reads'>>
  readonly #asks: SubscriptionRef.SubscriptionRef<number>

  private constructor(refs: {
    readonly places: SubscriptionRef.SubscriptionRef<ReadonlyMap<Place, 'waits' | 'reads'>>
    readonly asks: SubscriptionRef.SubscriptionRef<number>
  }) {
    this.#places = refs.places
    this.#asks = refs.asks
  }

  static readonly make = Effect.gen(function* () {
    const places = yield* SubscriptionRef.make<ReadonlyMap<Place, 'waits' | 'reads'>>(new Map())
    const asks = yield* SubscriptionRef.make(0)

    return new LiveTrouble({ places, asks })
  })

  /** Whether asking again later can answer: an overloaded or unreachable server, never a refusal. */
  static readonly passes = (error: unknown): boolean =>
    Option.exists(
      Schema.decodeUnknownOption(FailureShape)(error),
      ({ _tag: tag, by }) => passingTags.has(tag) || (tag === 'OperationDenied' && by === 'transport/limits'),
    )

  /** The page's one trouble of `about`, whichever copy of its connection asks. */
  static readonly of = (about: string): Effect.Effect<LiveTrouble, never, KernelClient> =>
    Effect.gen(function* () {
      const page = Connection.of(yield* KernelClient)
      const known = kept.get(page)?.get(about)
      if (known !== undefined) return known
      const made = yield* LiveTrouble.make
      const all = kept.get(page) ?? new Map<string, LiveTrouble>()
      const first = all.get(about) ?? made
      kept.set(page, all.set(about, first))

      return first
    })

  /** One view's reads, for as long as the scope lasts: what it says of itself, and nothing once it is gone. */
  readonly place = Effect.gen({ self: this }, function* () {
    const place: Place = {}
    const says = (state: TroubleState) =>
      SubscriptionRef.update(this.#places, places => {
        if ((places.get(place) ?? 'none') === state) return places
        const next = new Map(places)
        if (state === 'none') next.delete(place)
        else next.set(place, state)
        return next
      })
    yield* Effect.addFinalizer(() => says('none'))

    return { says }
  })

  readonly state: Stream.Stream<TroubleState> = Stream.suspend(() =>
    SubscriptionRef.changes(this.#places).pipe(
      Stream.map((places): TroubleState => {
        if (places.size === 0) return 'none'
        return [...places.values()].includes('reads') ? 'reads' : 'waits'
      }),
      Stream.changes,
    ),
  )

  /** A person's Retry: every view that waits for its next try reads now. */
  readonly retry: Effect.Effect<void> = Effect.suspend(() => SubscriptionRef.update(this.#asks, asks => asks + 1))

  /** Done at the next Retry. */
  readonly asked: Effect.Effect<void> = Effect.suspend(() => SubscriptionRef.changes(this.#asks).pipe(Stream.drop(1), Stream.take(1), Stream.runDrain))
}

const kept = new WeakMap<TransportClient, Map<string, LiveTrouble>>()
