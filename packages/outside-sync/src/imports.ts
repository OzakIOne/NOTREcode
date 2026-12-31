import { Effect, Option } from 'effect'
import type { ImportDetails, ImportKey } from './contracts.ts'

/** Remote-first imports have no local entity until the consumer accepts them. Read the
 * key inside the writer lock so a concurrent pull sees the first insertion. */
export const syncImports = Effect.fn('outside-sync reconcile')(function* <
  Local,
  Remote extends ImportDetails,
  E = never,
  R = never,
  FetchError = never,
  FetchEnv = never,
  PushError = never,
  PushEnv = never,
>(input: {
  readonly source: string
  readonly linked: ReadonlyArray<Local>
  readonly externalId: (item: Local) => string
  readonly push: ((item: Local) => Effect.Effect<void, PushError, PushEnv>) | undefined
  readonly fetch: Effect.Effect<{ readonly issues: ReadonlyArray<Remote>; readonly complete: boolean }, FetchError, FetchEnv>
  readonly serialized: <A, Error, Env>(write: Effect.Effect<A, Error, Env>) => Effect.Effect<A, Error, Env>
  readonly find: (key: ImportKey) => Effect.Effect<Option.Option<Local>, E, R>
  readonly create: (issue: Remote) => Effect.Effect<void, E, R>
  readonly update: (item: Local, issue: Remote) => Effect.Effect<void, E, R>
  readonly link?: (issues: ReadonlyArray<Remote>) => Effect.Effect<void, E, R>
  readonly missing: (item: Local) => Effect.Effect<unknown, E, R>
}) {
  if (input.push !== undefined) yield* Effect.forEach(input.linked, input.push, { discard: true })
  const page = yield* input.fetch
  const seen = new Set<string>()
  yield* Effect.forEach(
    page.issues,
    issue => {
      const key = { source: input.source, externalId: issue.key }
      seen.add(key.externalId)
      return input
        .serialized(Effect.flatMap(input.find(key), found => (Option.isSome(found) ? input.update(found.value, issue) : input.create(issue))))
        .pipe(Effect.withSpan('outside-sync import', { attributes: { ...key, comments: issue.comments.length, labels: issue.labels.length } }))
    },
    { discard: true },
  )
  // Resolve cross-issue references only once every imported key is visible.
  if (input.link !== undefined) yield* input.link(page.issues)
  // Label filters and truncated pages cannot establish deletion.
  if (page.complete)
    yield* Effect.forEach(
      input.linked.filter(item => !seen.has(input.externalId(item))),
      input.missing,
      { discard: true },
    )

  return page
})

/** A pushed comment can come back in the same read. Repeated pages can overlap too. */
export const freshComments = (issue: ImportDetails, known: Set<string>) =>
  issue.comments.filter(comment => {
    if (known.has(comment.id)) return false
    known.add(comment.id)
    return true
  })
