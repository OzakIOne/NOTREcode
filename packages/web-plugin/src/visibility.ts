import { Clock, Duration, Effect, Queue, Ref, Stream } from 'effect'

/**
 * Whether this page is in a tab the person is looking at (true outside a browser): a hidden tab keeps its streams open
 * but starts no new polls, so several open tabs do not multiply the server reads of the same status items and panels.
 */
const pageVisible = (): boolean => globalThis.document?.visibilityState !== 'hidden'

/** `source` without what it emits while the tab is hidden: the subscription stays open, and what it missed is not kept. */
const onlyVisible = <A, E, R>(source: Stream.Stream<A, E, R>): Stream.Stream<A, E, R> => Stream.filter(source, pageVisible)

/** A `Stream.tick` that emits only while the page is visible: the first tick is immediate, as `Stream.tick`'s is. */
const visibleTick = (every: Duration.Input): Stream.Stream<void> => onlyVisible(Stream.tick(every))

/** Each time the person comes back to this page: its tab shown again or its window focused. Nothing outside a browser. */
export const pageShown: Stream.Stream<void> = Stream.callback<void>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const shown = () => {
        if (pageVisible()) Queue.offerUnsafe(queue, undefined)
      }
      globalThis.document?.addEventListener('visibilitychange', shown)
      globalThis.addEventListener?.('focus', shown)
      return shown
    }),
    shown =>
      Effect.sync(() => {
        globalThis.document?.removeEventListener('visibilitychange', shown)
        globalThis.removeEventListener?.('focus', shown)
      }),
  ),
)

/** Whether the page is shown, now and at each change of its tab's visibility. Always shown outside a browser. */
const pageVisibility: Stream.Stream<boolean> = Stream.callback<boolean>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const changed = () => {
        Queue.offerUnsafe(queue, pageVisible())
      }
      Queue.offerUnsafe(queue, pageVisible())
      globalThis.document?.addEventListener('visibilitychange', changed)
      return changed
    }),
    changed => Effect.sync(() => globalThis.document?.removeEventListener('visibilitychange', changed)),
  ),
).pipe(Stream.changes)

/**
 * Follows `source` while the page is shown and ends it while the tab is hidden, following it anew when the person is
 * back: a pushed feed (a server stream) costs the server nothing for a background tab, as a hidden tab's polls do not.
 */
const whileVisible = <A, E, R>(source: Stream.Stream<A, E, R>): Stream.Stream<A, E, R> =>
  pageVisibility.pipe(Stream.switchMap(visible => (visible ? source : Stream.empty)))

/**
 * When a view reads the server again: now and every `every` while its tab is shown, never while it is hidden, and at once
 * when the person is back, so what they find is fresh.
 */
const visiblePoll = (every: Duration.Input): Stream.Stream<void> => whileVisible(Stream.tick(every))

/** Done at once while the page is shown, else when the person is back. */
const shown: Effect.Effect<void> = Effect.suspend(() =>
  pageVisible() ? Effect.void : pageVisibility.pipe(Stream.filter(Boolean), Stream.take(1), Stream.runDrain),
)

/**
 * `changes` for a reader nobody looks at while the page is hidden: they wait, and the newest one comes at once when the
 * person is back, however many there were. The source stays open, so no change is missed; only the reads it asks for
 * wait. A source that ends or fails says so after the change it left.
 */
const whenShown = <A, E, R>(changes: Stream.Stream<A, E, R>): Stream.Stream<A, E, R> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Stream.toQueue(changes, { capacity: 1, strategy: 'sliding' })
      const next = Effect.gen(function* () {
        const first = yield* Queue.take(queue)
        yield* shown
        // The queue keeps its end or failure: the next take reports it.
        const newer = yield* Queue.clear(queue).pipe(Effect.catch(() => Effect.succeed<Array<A>>([])))

        return newer.at(-1) ?? first
      })

      return Stream.fromEffectRepeat(next)
    }),
  )

/**
 * When a reader that already read at opening reads again: every `every` while the page is shown, nothing while the tab is
 * hidden, and once as soon as it is shown again, for all it missed.
 */
const rereads = (every: Duration.Input): Stream.Stream<void> => Stream.suspend(() => whileVisible(Stream.tick(every)).pipe(Stream.drop(pageVisible() ? 1 : 0)))

const inputEvents = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const

/** Each pointer, key or wheel input on this page. Nothing outside a browser. */
const pageInput: Stream.Stream<void> = Stream.callback<void>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const input = () => {
        Queue.offerUnsafe(queue, undefined)
      }
      for (const event of inputEvents) globalThis.addEventListener?.(event, input, { passive: true })
      return input
    }),
    input =>
      Effect.sync(() => {
        for (const event of inputEvents) globalThis.removeEventListener?.(event, input)
      }),
  ),
)

/** Whether the person used this page in the last `idleAfter`: true at once, then each change. */
const inUse = (idleAfter: Duration.Input): Stream.Stream<boolean> =>
  Stream.callback<boolean>(queue =>
    Effect.gen(function* () {
      const quietMs = Duration.toMillis(Duration.fromInputUnsafe(idleAfter))
      const lastInput = yield* Ref.make(yield* Clock.currentTimeMillis)
      const woken = yield* Queue.sliding<void>(1)
      yield* pageInput.pipe(
        Stream.runForEach(() =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap(now => Ref.set(lastInput, now)),
            Effect.andThen(Queue.offer(woken, undefined)),
          ),
        ),
        Effect.forkScoped,
      )
      const left = Effect.gen(function* () {
        return quietMs - ((yield* Clock.currentTimeMillis) - (yield* Ref.get(lastInput)))
      })
      const untilQuiet: Effect.Effect<void> = Effect.gen(function* () {
        // Emptied before the look at the clock: an input that lands after it is either counted or still in the queue.
        yield* Queue.clear(woken)
        const wait = yield* left
        if (wait <= 0) return
        yield* Effect.sleep(wait)
        return yield* untilQuiet
      })

      return yield* Effect.gen(function* () {
        Queue.offerUnsafe(queue, true)
        yield* untilQuiet
        Queue.offerUnsafe(queue, false)
        yield* Queue.take(woken)
      }).pipe(Effect.forever)
    }),
  )

/**
 * A pushed feed at the pace of someone watching: `source` is followed at `every` while the person used the page in the
 * last `idleAfter`, opened anew at `idleEvery` once they have not, and at `every` again at their next input. A hidden tab
 * follows nothing.
 */
const whileInUse = <A, E, R>(
  pace: { readonly every: Duration.Input; readonly idleEvery: Duration.Input; readonly idleAfter: Duration.Input },
  source: (every: Duration.Duration) => Stream.Stream<A, E, R>,
): Stream.Stream<A, E, R> =>
  whileVisible(inUse(pace.idleAfter).pipe(Stream.switchMap(used => source(Duration.fromInputUnsafe(used ? pace.every : pace.idleEvery)))))

/** Streams paced by whether the person is looking at this page. */
export class PageVisibility {
  static readonly now = pageVisible
  static readonly tick = visibleTick
  static readonly poll = visiblePoll
  static readonly followInUse = whileInUse
  static readonly follow = whileVisible
  static readonly shown = shown
  static readonly whenShown = whenShown
  static readonly only = onlyVisible
  static readonly rereads = rereads
}
