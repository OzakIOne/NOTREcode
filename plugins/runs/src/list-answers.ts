import { ContentHash } from '@notrecode/kernel/hash'
import type { RunSummary } from './contracts.ts'

/** Queries whose previous answer is kept: a page asks a handful of thread and filter combinations, and an entry is one hash. */
const maxHeld = 64

/** What a `runs.list` call asked, as the journal applied it: two calls that ask the same thing compare the same answers. */
export interface ListQuery {
  readonly states?: ReadonlyArray<string> | undefined
  readonly kind?: string | undefined
  readonly kinds?: ReadonlyArray<string> | undefined
  readonly threadId?: string | undefined
  readonly threadIds?: ReadonlyArray<string> | undefined
  readonly project?: string | undefined
  readonly runIds?: ReadonlyArray<string> | undefined
  readonly perThread?: number | undefined
  /** The page size the call applied, `runs.list`'s own default filled in. */
  readonly limit: number
}

/** States and ids come from a filter a person or an agent wrote, so the same list in another order is one query. */
const inOrder = (values: ReadonlyArray<string> | undefined) => (values === undefined ? null : [...values].sort())

/** The key two calls that ask the same thing share: what their answers are compared under. */
export const listQueryKey = (asked: ListQuery): string =>
  JSON.stringify([
    inOrder(asked.states),
    asked.kind ?? null,
    inOrder(asked.kinds),
    asked.threadId ?? null,
    inOrder(asked.threadIds),
    asked.project ?? null,
    inOrder(asked.runIds),
    asked.perThread ?? null,
    asked.limit,
  ])

/** Whether a `runs.list` answer is the one the same query gave before. */
export interface ListAnswers {
  readonly sameAsBefore: (key: string, answer: ReadonlyArray<RunSummary>) => boolean
}

/**
 * Whether a `runs.list` answer repeats the one before it: a thread's page asks for its newest runs again for each of its
 * callers, and how many of those answers were the same as the previous one was unknown. This holds the hash of the last
 * answer per query key and nothing else — no answer, no payload, nothing written — so a trace read counts the calls whose
 * `sameAsBefore` is true. The oldest query is evicted past `maxHeld`, and a process that restarts starts over.
 */
export const previousAnswers = (): ListAnswers => {
  /** Oldest query first: a key that answers again moves to the end. */
  const held = new Map<string, string>()

  return {
    sameAsBefore: (key, answer) => {
      const hash = ContentHash.long(JSON.stringify(answer))
      const before = held.get(key)
      held.delete(key)
      held.set(key, hash)
      for (const oldest of held.keys()) {
        if (held.size <= maxHeld) break
        held.delete(oldest)
      }

      return before === hash
    },
  }
}
