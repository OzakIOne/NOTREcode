import type { Participant } from '@notrecode/kernel/invocation'
import { Array, Effect, Schema } from 'effect'
import type { SqlClient } from 'effect/sql'
import { DraftThreadGone, KeptDraft } from './contracts.ts'
import { storageFailure } from './store.ts'

/**
 * What one person typed in a thread's composer and did not send, one row per person and thread (`draft_kept`). Plain
 * text with a counter, not a CRDT: one person rarely types on two devices at once, and the device that finds its base
 * stale merges by itself (`kept-merge.ts`). Every write names the `seq` it was edited from, in one SQL statement, so two
 * processes on one database never overwrite each other.
 */

/**
 * How long after its last write a kept draft may still lag the field: the words typed in the second before Enter were not
 * kept yet, so the message says more than the draft it empties.
 */
const lagMillis = 10_000

/** The message carries this draft: the same words, or the draft as it was a moment ago. */
const isWordsOf = (draft: KeptDraft, message: string, at: number) => {
  const words = draft.text.trim()
  return words === message.trim() || (at - draft.updatedAt <= lagMillis && message.trim().startsWith(words))
}

/** Whose draft: the caller as its invocation names it, a person of another installation apart from a local one. */
export interface KeptOwner {
  readonly participant: string
  readonly installation: string
}

export const keptOwnerOf = (participant: Participant): KeptOwner => ({ participant: participant.id, installation: participant.installation ?? '' })

const Row = Schema.Struct({
  text: Schema.String,
  seq: KeptDraft.fields.seq,
  write_id: Schema.NullOr(Schema.String),
  emptied: KeptDraft.fields.emptied,
  updated_at: KeptDraft.fields.updatedAt,
})
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const decodeThreads = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ thread: Schema.String })))

/** A row that does not decode is named without its content: a decode error quotes the value, here a person's words. */
const keptFailure = (cause: { readonly _tag: string; readonly message: string }) =>
  storageFailure(cause._tag === 'SchemaError' ? { message: 'a kept draft is stored in a form this version does not read' } : cause)

const threadGone = (thread: string) => new DraftThreadGone({ thread, hint: 'the thread was deleted for good; copy the text into another thread to keep it' })

const keptOf = (thread: string, row: typeof Row.Type | undefined): KeptDraft =>
  row === undefined
    ? { thread, text: '', seq: 0, write: null, emptied: null, updatedAt: 0 }
    : { thread, text: row.text, seq: row.seq, write: row.write_id, emptied: row.emptied, updatedAt: row.updated_at }

export const makeKeptStore = (sql: SqlClient.SqlClient) => {
  const read = Effect.fn('drafts kept read')(function* (owner: KeptOwner, thread: string) {
    const rows = yield* sql`SELECT text, seq, write_id, emptied, updated_at FROM draft_kept
      WHERE participant = ${owner.participant} AND installation = ${owner.installation} AND thread = ${thread}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.mapError(keptFailure),
    )

    return keptOf(thread, rows[0])
  })

  const isPurged = Effect.fn('drafts kept purged')(function* (thread: string) {
    const rows = yield* sql`SELECT 1 FROM draft_kept_purged WHERE thread = ${thread}`.pipe(Effect.mapError(keptFailure))

    return rows.length > 0
  })

  /** Forgets that a thread's deletion was asked for: its drafts are gone, or the thread stayed. */
  const settled = Effect.fn('drafts kept settled')(function* (threads: ReadonlyArray<string>) {
    if (threads.length === 0) return
    yield* sql`DELETE FROM draft_kept_purging WHERE ${sql.in('thread', threads)}`.pipe(Effect.mapError(keptFailure))
  })

  return {
    read,
    settled,

    /** Notes the threads a deletion is about to start on, so a deletion that stops half way is not forgotten. */
    purging: Effect.fn('drafts kept purging')(function* (threads: ReadonlyArray<string>) {
      if (!Array.isReadonlyArrayNonEmpty(threads)) return
      yield* sql`INSERT INTO draft_kept_purging ${sql.insert(Array.map(threads, thread => ({ thread })))} ON CONFLICT (thread) DO NOTHING`.pipe(
        Effect.mapError(keptFailure),
      )
    }),

    /** The threads whose deletion never said how it ended. */
    // whole-table-read: it holds only the threads whose purge has not finished, and each of them is asked for
    unsettled: sql`SELECT thread FROM draft_kept_purging ORDER BY thread`.pipe(
      Effect.flatMap(decodeThreads),
      Effect.map(rows => rows.map(row => row.thread)),
      Effect.mapError(keptFailure),
      Effect.withSpan('drafts kept unsettled'),
    ),

    /** Writes `text` over the `seq` it was edited from; a draft that moved on since is answered, not overwritten. */
    keep: Effect.fn('drafts kept keep')(function* (input: {
      readonly owner: KeptOwner
      readonly thread: string
      readonly text: string
      readonly base: number
      readonly write: string
      readonly emptied: 'deleted' | 'moved'
      readonly at: number
    }) {
      const current = yield* read(input.owner, input.thread)
      // The answer of an earlier try was lost: that write landed.
      if (current.write === input.write) return { kept: true, changed: false, draft: current }
      if (current.seq !== input.base) {
        if (current.seq === 0 && (yield* isPurged(input.thread))) return yield* threadGone(input.thread)
        return { kept: false, changed: false, draft: current }
      }
      const emptied = input.text === '' ? input.emptied : null
      const written = yield* sql`INSERT INTO draft_kept (participant, installation, thread, text, seq, write_id, emptied, updated_at)
        SELECT ${input.owner.participant}, ${input.owner.installation}, ${input.thread}, ${input.text}, ${input.base + 1}, ${input.write}, ${emptied}, ${input.at}
        WHERE NOT EXISTS (SELECT 1 FROM draft_kept_purged WHERE thread = ${input.thread})
        ON CONFLICT (participant, installation, thread) DO UPDATE SET
          text = excluded.text, seq = excluded.seq, write_id = excluded.write_id, emptied = excluded.emptied, updated_at = excluded.updated_at
        WHERE draft_kept.seq = ${input.base}
        RETURNING text, seq, write_id, emptied, updated_at`.pipe(Effect.flatMap(decodeRows), Effect.mapError(keptFailure))
      const row = written[0]
      if (row === undefined && (yield* isPurged(input.thread))) return yield* threadGone(input.thread)
      // Another process wrote between the read and this statement.
      if (row === undefined) return { kept: false, changed: false, draft: yield* read(input.owner, input.thread) }

      return { kept: true, changed: true, draft: keptOf(input.thread, row) }
    }),

    /**
     * Empties the draft its owner just sent, and only when it holds the words sent: a queued message leaves minutes after
     * it was typed, and must not take what the person typed since. Answers the emptied draft, or nothing when it was kept.
     */
    sent: Effect.fn('drafts kept sent')(function* (input: { readonly owner: KeptOwner; readonly thread: string; readonly text: string; readonly at: number }) {
      const current = yield* read(input.owner, input.thread)
      if (current.text.trim() === '' || !isWordsOf(current, input.text, input.at)) return undefined
      const cleared = yield* sql`UPDATE draft_kept SET text = '', seq = seq + 1, write_id = NULL, emptied = 'sent', updated_at = ${input.at}
        WHERE participant = ${input.owner.participant} AND installation = ${input.owner.installation} AND thread = ${input.thread} AND seq = ${current.seq}
        RETURNING text, seq, write_id, emptied, updated_at`.pipe(Effect.flatMap(decodeRows), Effect.mapError(keptFailure))
      const row = cleared[0]

      return row === undefined ? undefined : keptOf(input.thread, row)
    }),

    /**
     * Removes every person's draft of threads deleted for good. The threads are marked first, and `keep` reads the mark in
     * the statement that writes, so no write lands after the removal.
     */
    purge: Effect.fn('drafts kept purge')(function* (input: { readonly threads: ReadonlyArray<string>; readonly at: number }) {
      if (!Array.isReadonlyArrayNonEmpty(input.threads)) return
      yield* sql`INSERT INTO draft_kept_purged ${sql.insert(Array.map(input.threads, thread => ({ thread, at: input.at })))} ON CONFLICT (thread) DO NOTHING`.pipe(
        Effect.mapError(keptFailure),
      )
      yield* sql`DELETE FROM draft_kept WHERE ${sql.in('thread', input.threads)}`.pipe(Effect.mapError(keptFailure))
      yield* settled(input.threads)
    }),

    /** A thread deleted here came back with its id (a hosting move), so drafts are kept on it again. */
    revive: Effect.fn('drafts kept revive')(function* (thread: string) {
      yield* sql`DELETE FROM draft_kept_purged WHERE thread = ${thread}`.pipe(Effect.mapError(keptFailure))
    }),
  }
}

export type KeptStore = ReturnType<typeof makeKeptStore>
