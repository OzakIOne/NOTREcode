import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesList } from '@notrecode/threads/contracts'
import { Effect } from 'effect'

/** How far back a check looks: as far as the longest transcript read of this plugin. */
const reach = 10_000
/** Threads remembered at once, so a server that runs for weeks keeps a bounded list. */
const remembered = 4096

/** What `last` answers for a thread that never started one, before every time there is. */
const never = -Infinity

/**
 * When a thread last started a CLI subagent, for the cost of its newest message. Most threads never
 * do, and each change of one read hundreds of messages back to learn it again (2026-12-24). One that did long ago is no
 * different for its newer turns: a coordinator whose last one was 73,000 messages back read 2.8 MB for each look at its
 * page (2026-12-26). A thread only grows at its end (one whose messages were archived has them back before
 * `messages.list` answers), so a check looks only at the messages that came since the one before. A failed read
 * answers that one may start at any moment, and the caller reads the messages themselves.
 */
const make = () => {
  /** The last position looked at in each thread, and when its newest marker was written. */
  const checked = new Map<string, { readonly seq: number; readonly startedAt: number }>()
  const remember = (threadId: string, state: { readonly seq: number; readonly startedAt: number }) => {
    checked.delete(threadId)
    checked.set(threadId, state)
    if (checked.size <= remembered) return
    const oldest = checked.keys().next()
    if (!oldest.done) checked.delete(oldest.value)
  }

  /**
   * Epoch milliseconds, `-Infinity` for never. One span per check, and one for each of its two reads, so a stop tells
   * the read's time from what the check does around it. A read that failed ends the span with its error and leaves
   * `found` unknown.
   */
  const last = (threadId: string) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const newestRead = yield* kernel
        .invoke(messagesList, { thread: threadId, order: 'desc', limit: 1 })
        .pipe(Effect.withSpan('cli subagents read', { attributes: { thread: threadId, read: 'newest' } }))
      const newest = newestRead.messages[0]?.seq ?? 0
      const before = checked.get(threadId)
      const known = before === undefined || before.seq > newest ? { seq: newest - reach, startedAt: never } : before
      if (known.seq === newest) {
        yield* Effect.annotateCurrentSpan({ rows: newestRead.messages.length, found: false })

        return known.startedAt
      }
      const found = yield* kernel
        .invoke(messagesList, {
          thread: threadId,
          extension: 'agent.subagent',
          order: 'desc',
          limit: 1,
          within: Math.min(reach, newest - known.seq),
        })
        .pipe(Effect.withSpan('cli subagents read', { attributes: { thread: threadId, read: 'since' } }))
      const startedAt = found.messages[0]?.at ?? known.startedAt
      remember(threadId, { seq: newest, startedAt })
      yield* Effect.annotateCurrentSpan({ rows: newestRead.messages.length + found.messages.length, found: found.messages[0] !== undefined })

      return startedAt
    }).pipe(
      Effect.withSpan('cli subagents check', { attributes: { thread: threadId, found: null } }),
      Effect.orElseSucceed(() => Infinity),
    )
  /** Whether it started none, ever or from `since` on. */
  const none = (threadId: string, since = 0) => Effect.map(last(threadId), startedAt => startedAt < since)

  return { last, none }
}

export class CliSubagentCheck {
  static readonly make = make
}
