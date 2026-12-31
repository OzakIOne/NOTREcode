import { Clock, Effect, Option, PubSub, Ref, Semaphore, Stream } from 'effect'
import type { KeepAwakeHolder, KeepAwakeStatus } from './contracts.ts'
import type { InhibitorHandle, SleepInhibitorShape } from './inhibitor.ts'

/** One piece of work asking the machine to stay awake: what it is, which operation it calls and on what. */
export interface KeepAwakeWork {
  /** Stable per work; a second retain of the same key counts as another holder of it. */
  readonly key: string
  /** What the work is, in user terms: `a run in flight`. */
  readonly label: string
  /** The operation the work calls. */
  readonly operation: string
  /** The run, worker or thread it belongs to; null when the operation's input names none. */
  readonly subject: string | null
  /** Asks for a hold on AC power only: alone, it leaves a machine on battery as it is. Default false. */
  readonly onlyOnAc?: boolean | undefined
}

/** How the counter behaves: whether it may hold at all, and what one hold asks the platform for. */
export interface KeepAwakeOptions {
  readonly inhibitor: SleepInhibitorShape
  /** False (`mode: off`) keeps the count but never asks the platform: status stays reportable and holds nothing. */
  readonly enabled: boolean
  readonly keepDisplayAwake: boolean
  readonly systemSleepOnAc: boolean
}

export interface KeepAwakeShape {
  /** One holder of an inhibitor: the first retain holds the OS assertion, later ones join it. */
  readonly retain: (work: KeepAwakeWork) => Effect.Effect<void>
  /** Gives up one holder of `key`: the last release at zero releases the assertion. Unknown keys are ignored. */
  readonly release: (key: string) => Effect.Effect<void>
  /** Who holds the inhibitor and why, oldest first. */
  readonly status: Effect.Effect<KeepAwakeStatus>
  /**
   * Lets the machine sleep now: the assertion goes and the work holding it stops holding it, even as another start of
   * the same work joins it. Work that starts after this holds it again. Answers the status that follows.
   */
  readonly letSleep: Effect.Effect<KeepAwakeStatus>
  /** The status on subscribing, then again each time a transition moves it: the holders, the hold or its failure. */
  readonly changes: Stream.Stream<KeepAwakeStatus>
}

interface Held {
  readonly holder: KeepAwakeHolder
  /** How many pieces of work named this key; it goes when the last one releases. */
  readonly count: number
  /** A person let the machine sleep while this work ran: it no longer holds the machine awake. */
  readonly letGo: boolean
  /** It asks for a hold on AC power only. */
  readonly onlyOnAc: boolean
}

/** The work that holds the machine awake: what was not let go, oldest first. */
const holdingOf = (held: ReadonlyMap<string, Held>): ReadonlyArray<Held> =>
  [...held.values()].filter(item => !item.letGo).sort((left, right) => left.holder.since - right.holder.since)

/** The reason the platform tool records: the work's own words, never its command line or its paths. */
const reasonOf = (holder: KeepAwakeHolder): string => `${holder.label} (${holder.operation})`

/**
 * The reference-counted sleep inhibitor: the first piece of work to start holds one OS assertion, the last piece to
 * finish releases it, and `status` says who holds it and why. Transitions run one at a time, so N concurrent starts
 * still hold one child and a release racing a retain cannot release the assertion the new work now needs.
 */
export const makeKeepAwake = Effect.fn('keep awake make')(function* (options: KeepAwakeOptions) {
  const gate = yield* Semaphore.make(1)
  const held = yield* Ref.make<ReadonlyMap<string, Held>>(new Map())
  const assertion = yield* Ref.make<Option.Option<{ readonly handle: InhibitorHandle; readonly onlyOnAc: boolean }>>(Option.none())
  const moved = yield* PubSub.unbounded<void>()

  /**
   * Brings the assertion in line with who holds: the only place the platform is asked. When the kind of hold changes,
   * the new one starts before the old one goes, so the machine is never free to sleep in between.
   */
  const settle = Effect.gen(function* () {
    if (!options.enabled) return
    const holding = holdingOf(yield* Ref.get(held))
    const current = yield* Ref.get(assertion)
    const oldest = holding[0]
    if (oldest === undefined) {
      yield* Ref.set(assertion, Option.none())
    } else {
      const onlyOnAc = holding.every(item => item.onlyOnAc)
      if (Option.isSome(current) && current.value.onlyOnAc === onlyOnAc) return
      const handle = yield* options.inhibitor.hold({
        reason: reasonOf(oldest.holder),
        keepDisplayAwake: options.keepDisplayAwake,
        // Work that starts next to a hold for AC power adds to it: what that hold prevents stays prevented.
        systemSleepOnAc: options.systemSleepOnAc || holding.some(item => item.onlyOnAc),
        onlyOnAc,
      })
      yield* Ref.set(assertion, Option.some({ handle, onlyOnAc }))
    }
    if (Option.isSome(current)) yield* current.value.handle.release
  })

  /** What this generation holds goes with it: closing the plugin's scope releases the assertion, whatever is in flight. */
  yield* Effect.addFinalizer(() =>
    Effect.flatMap(Ref.get(assertion), current => {
      if (Option.isNone(current)) return Effect.void
      return current.value.handle.release
    }),
  )

  const retain = (work: KeepAwakeWork) =>
    gate
      .withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(held)
          const existing = current.get(work.key)
          if (existing !== undefined) {
            yield* Ref.set(held, new Map(current).set(work.key, { ...existing, count: existing.count + 1 }))
          } else {
            const holder: KeepAwakeHolder = {
              key: work.key,
              label: work.label,
              operation: work.operation,
              subject: work.subject,
              since: yield* Clock.currentTimeMillis,
            }
            yield* Ref.set(held, new Map(current).set(work.key, { holder, count: 1, letGo: false, onlyOnAc: work.onlyOnAc ?? false }))
          }
          yield* settle
        }),
      )
      .pipe(Effect.andThen(PubSub.publish(moved, undefined)))

  const release = (key: string) =>
    gate
      .withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(held)
          const existing = current.get(key)
          if (existing === undefined) return
          const remaining = existing.count - 1
          const next = new Map(current)
          if (remaining > 0) next.set(key, { ...existing, count: remaining })
          else next.delete(key)
          yield* Ref.set(held, next)
          yield* settle
        }),
      )
      .pipe(Effect.andThen(PubSub.publish(moved, undefined)))

  const status = Effect.gen(function* () {
    const current = yield* Ref.get(held)
    const unavailable = yield* options.inhibitor.unavailable

    return {
      enabled: options.enabled,
      inhibited: Option.isSome(yield* Ref.get(assertion)),
      inhibitor: options.inhibitor.kind,
      keepDisplayAwake: options.keepDisplayAwake,
      unavailable: Option.getOrNull(Option.map(unavailable, failure => `${failure.summary} ${failure.hint}`)),
      holders: holdingOf(current).map(item => item.holder),
    } satisfies KeepAwakeStatus
  })

  const letSleep = gate
    .withPermits(1)(
      Effect.gen(function* () {
        yield* Ref.update(held, current => new Map([...current].map(([key, item]) => [key, { ...item, letGo: true }])))
        yield* settle
      }),
    )
    .pipe(Effect.andThen(PubSub.publish(moved, undefined)), Effect.andThen(status))

  // Subscribed before the first status is read, so a transition between the two is not lost. A second retain of a key
  // already held moves nothing a view draws, so an equal status is not sent again.
  const changes = Stream.unwrap(
    Effect.map(PubSub.subscribe(moved), subscription => Stream.concat(Stream.make(undefined), Stream.fromSubscription(subscription))),
  ).pipe(
    Stream.mapEffect(() => status),
    Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
  )

  return { retain, release, status, letSleep, changes } satisfies KeepAwakeShape
})
