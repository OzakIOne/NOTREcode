import { contributeEach, CurrentInvocation, type EachContribution } from '@maocode/kernel'
import { Deferred, Duration, Effect, Ref } from 'effect'

/**
 * The stagger rule of a fan-out (VISION 13.28): the children of one fan-out start one at a time, and each next one starts
 * once the previous one's **first model response** arrived — the provider has just cached the prefix the batch shares, so
 * every later sibling reads that entry warm instead of paying it cold. Byte-identical prefixes alone get a hit only from a
 * request that ran a few seconds earlier; this is the request that ran a few seconds earlier.
 *
 * `maxWaitMs` bounds the wait, so a provider that answers slowly (or a first call that fails) never holds the batch: the
 * sibling starts anyway. A cancelled parent interrupts the wait like any other effect, so no child starts after it.
 *
 * One copy for every fan-out (`bestof.start`, `swarm.start`, `agent.delegate`): a plugin contributes the observer below
 * and hands the `Stagger` to its start loop; nothing here knows which plugin asked.
 */
export interface StaggerOptions {
  /**
   * Space the children of a batch on their responses. Default **on**: it saves tokens and spends none (a sibling that
   * reads the shared prefix warm costs less than one that misses it). Off starts every child at once.
   */
  readonly enabled?: boolean
  /** The longest a sibling waits for the previous child's first model response before starting anyway. Default 3000. */
  readonly maxWaitMs?: number
  /**
   * What releases the next sibling. `first-response` (the default) is the first streamed element, the earliest signal
   * that the previous child's call is being served. `call-completed` waits for the call to finish, which is when a
   * provider has actually committed the prompt prefix to its cache: measured on the OpenCode Go gateway (2026-12-08),
   * spacing on the first element started the second child ~200 ms after the first began, whose cache entry did not exist
   * yet, so its first call reported 0 cached tokens while the third child, started a moment later, read the prefix warm.
   */
  readonly releaseOn?: 'first-response' | 'call-completed'
}

/** What a batch waits out between two starts. One instance per fan-out call. */
const defaultStaggerMaxWaitMs = 3_000

export interface Stagger {
  /** False when this batch does not space its children at all: every start goes through at once. */
  readonly enabled: boolean
  /** What releases the next sibling (`first-response` unless the batch waits for the call to finish). */
  readonly releaseOn: 'first-response' | 'call-completed'
  /** Registers a child's run id before its start, so a response that arrives at once is not missed. */
  readonly track: (runId: string) => Effect.Effect<void>
  /** Waits until that child's first model response arrived, or `maxWaitMs` passed. Interruptible. */
  readonly waitFor: (runId: string) => Effect.Effect<void>
  /** Forgets a child: nothing waits on its response any more. */
  readonly forget: (runId: string) => Effect.Effect<void>
  /** Completes a child's signal: its first model response is in. Called by the `models.invoke` observer. */
  readonly responded: (runId: string) => Effect.Effect<void>
}

/** The run ids a batch is waiting on, each with the signal its first model response completes. */
export const makeStagger = (options: StaggerOptions = {}): Effect.Effect<Stagger> =>
  Effect.gen(function* () {
    const enabled = options.enabled ?? true
    const releaseOn = options.releaseOn ?? 'first-response'
    const maxWaitMs = Math.max(0, options.maxWaitMs ?? defaultStaggerMaxWaitMs)
    const waiting = yield* Ref.make<ReadonlyMap<string, Deferred.Deferred<void>>>(new Map())
    const forget = (runId: string) => Ref.update(waiting, signals => without(signals, runId))
    return {
      enabled,
      releaseOn,
      track: runId =>
        enabled ? Effect.flatMap(Deferred.make<void>(), signal => Ref.update(waiting, signals => new Map(signals).set(runId, signal))) : Effect.void,
      waitFor: runId =>
        Effect.gen(function* () {
          if (!enabled || maxWaitMs === 0) return
          const signal = (yield* Ref.get(waiting)).get(runId)
          if (signal === undefined) return
          // Nothing cancels this but the caller's own cancel: the sibling starts when the response is in, or at the cap.
          yield* Effect.raceFirst(Deferred.await(signal), Effect.sleep(Duration.millis(maxWaitMs)))
        }),
      forget,
      responded: runId =>
        Effect.gen(function* () {
          const signal = (yield* Ref.get(waiting)).get(runId)
          if (signal === undefined) return
          yield* Deferred.succeed(signal, undefined)
        }),
    }
  })

const without = (signals: ReadonlyMap<string, Deferred.Deferred<void>>, runId: string) => {
  if (!signals.has(runId)) return signals
  const next = new Map(signals)
  next.delete(runId)
  return next
}

/**
 * Contributes the observer that releases a batch: the first element, completion or failure of a `models.invoke` under a
 * tracked run is that child's first model response. Bound by operation id, so a caller carries no dependency on the
 * models plugin and a kernel without it simply never staggers.
 */
export const firstModelResponse = (stagger: Stagger): EachContribution =>
  contributeEach({
    select: operation => operation.id === 'models.invoke',
    build: () => ({
      phase: 'observe',
      name: 'stagger-first-response',
      // A streaming call: `Element` is the first part of the answer. `Completed`/`Failed` release a call that streamed
      // nothing, so a failing child never holds its siblings to the whole window.
      tap: event => {
        if (event._tag !== 'Element' && event._tag !== 'Completed' && event._tag !== 'Failed') return Effect.void
        // A batch that waits for the call to finish ignores the first element: a provider caches the prefix when the
        // call completes, not when its first token arrives.
        if (event._tag === 'Element' && stagger.releaseOn === 'call-completed') return Effect.void
        return Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          yield* stagger.responded(invocation.correlationId)
        })
      },
    }),
  })
