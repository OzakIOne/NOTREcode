import { Cause, Clock, Context, Deferred, Effect, Exit, Option, Schema } from 'effect'
import { Codecs } from './codecs.ts'

/** How long a repeat still returns the first result: a double click, a retry after a lost answer. */
export const idempotencyWindowMillis = 10 * 60_000
const capacity = 4_096

interface Entry {
  readonly at: number
  readonly done: Deferred.Deferred<unknown, unknown>
}

/** A repeat's first answer, kept as the operation's JSON output, and when it was kept. */
export interface IdempotencyRecord {
  readonly at: number
  readonly result: Schema.Json
}

/**
 * Where settled answers are kept. The default is the kernel's own memory (`makeMemoryIdempotencyStore`), which a restart
 * forgets; a plugin's store (`@notrecode/storage/idempotency-store`) keeps a repeat working after one. A store
 * that cannot be read or written never fails the call whose answer it was keeping.
 */
export interface IdempotencyStoreShape {
  readonly get: (key: string) => Effect.Effect<Option.Option<IdempotencyRecord>>
  readonly put: (key: string, record: IdempotencyRecord) => Effect.Effect<void>
}

/** The store the kernel keeps settled answers in; in memory when no plugin provides one. */
export class IdempotencyStore extends Context.Service<IdempotencyStore, IdempotencyStoreShape>()('notrecode/IdempotencyStore') {}

/** In memory and bounded: a restart forgets it, which a repeat seconds apart never meets. */
export const makeMemoryIdempotencyStore = (): IdempotencyStoreShape => {
  const records = new Map<string, IdempotencyRecord>()
  const prune = (now: number) => {
    for (const [key, record] of records) if (now - record.at >= idempotencyWindowMillis) records.delete(key)
  }
  return {
    get: key =>
      Effect.gen(function* () {
        prune(yield* Clock.currentTimeMillis)

        return Option.fromUndefinedOr(records.get(key))
      }),
    put: (key, record) =>
      Effect.sync(() => {
        prune(record.at)
        records.set(key, record)
        for (const recorded of records.keys()) {
          if (records.size <= capacity) break
          records.delete(recorded)
        }
      }),
  }
}

/**
 * Runs each (caller, operation, key) once while its result is kept: a repeat that arrives during the first call waits
 * for it, one that arrives after returns its result, from memory or from the store. A failure is forgotten, so a retry
 * runs again.
 */
export const makeIdempotency = (store: IdempotencyStoreShape) => {
  const entries = new Map<string, Entry>()
  const prune = (now: number) => {
    for (const [key, entry] of entries) {
      if (Deferred.isDoneUnsafe(entry.done) && (now - entry.at >= idempotencyWindowMillis || entries.size > capacity)) entries.delete(key)
    }
  }
  const once = <A, E, R>(options: {
    readonly key: string
    readonly run: Effect.Effect<A, E, R>
    /** The operation's output codec: the answer is kept and read back as its JSON form. */
    readonly output: Schema.Codec<A, unknown>
  }): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      prune(now)
      const existing = entries.get(options.key)
      if (existing !== undefined) {
        // SAFETY: the key holds the operation id, so the call that settled it was this same operation, with this result type.
        const first = Deferred.await(existing.done) as Effect.Effect<A, E>
        return yield* first
      }
      const done = Deferred.makeUnsafe<unknown, unknown>()
      const answer = Effect.gen(function* () {
        entries.set(options.key, { at: now, done })
        const kept = yield* store
          .get(options.key)
          .pipe(
            Effect.catchCause(cause =>
              Effect.as(
                Effect.logWarning('an idempotency answer could not be read back, so the call runs', Cause.pretty(cause)),
                Option.none<IdempotencyRecord>(),
              ),
            ),
          )
        const remembered = Option.flatMap(kept, record => Schema.decodeUnknownOption(Codecs.json(options.output))(record.result))
        if (Option.isSome(remembered) && Option.isSome(kept)) {
          entries.set(options.key, { at: kept.value.at, done })
          return remembered.value
        }
        return yield* options.run.pipe(
          Effect.onExit(exit =>
            Effect.gen(function* () {
              if (Exit.isFailure(exit)) return
              const result = yield* Schema.encodeUnknownEffect(Codecs.json(options.output))(exit.value).pipe(Effect.orDie)
              yield* store
                .put(options.key, { at: now, result })
                .pipe(Effect.catchCause(cause => Effect.logWarning('an idempotency answer could not be kept', Cause.pretty(cause))))
            }),
          ),
        )
      })
      // An interrupted or failed first call is forgotten, and whoever waited on it gets the same end.
      return yield* answer.pipe(
        Effect.onExit(exit =>
          Effect.suspend(() => {
            if (Exit.isFailure(exit)) entries.delete(options.key)
            return Effect.asVoid(Deferred.done(done, exit))
          }),
        ),
      )
    })
  return { once }
}
