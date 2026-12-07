import type { Migration } from '@maocode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { ThreadNode, WorkstreamFailure } from './contracts.ts'

/**
 * Which work nodes a thread works on: one row per (thread, node), with the node's kind, title and file as they were when
 * it was linked, so the thread's card reads without opening the repository.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-workstream-thread-links',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE workstream_thread_links (
          thread_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          path TEXT NOT NULL,
          linked_at INTEGER NOT NULL,
          seq INTEGER NOT NULL,
          PRIMARY KEY (thread_id, node_id)
        )`,
      ),
    ),
  },
]

const Row = Schema.Struct({ id: Schema.String, kind: Schema.String, title: Schema.String, path: Schema.String, linkedAt: Schema.Number })
const decodeNodes = Schema.decodeUnknownEffect(Schema.Array(ThreadNode))
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const decodeThreadRows = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ threadId: Schema.String })))

const storageFailure = (cause: { readonly message: string }) =>
  new WorkstreamFailure({
    message: `the thread's work links could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry; the stored links are unchanged.',
  })

export const makeLinkStore = (sql: SqlClient.SqlClient) => {
  const list = (threadId: string) =>
    sql`SELECT node_id AS id, kind, title, path, linked_at AS "linkedAt" FROM workstream_thread_links WHERE thread_id = ${threadId} ORDER BY seq`.pipe(
      Effect.flatMap(decodeRows),
      Effect.flatMap(decodeNodes),
      Effect.mapError(storageFailure),
    )
  const link = (threadId: string, nodes: ReadonlyArray<typeof ThreadNode.Type>) =>
    sql
      .withTransaction(
        Effect.forEach(
          nodes,
          node =>
            sql`INSERT INTO workstream_thread_links (thread_id, node_id, kind, title, path, linked_at, seq)
              VALUES (${threadId}, ${node.id}, ${node.kind}, ${node.title}, ${node.path}, ${node.linkedAt},
                      (SELECT COALESCE(MAX(seq), 0) + 1 FROM workstream_thread_links WHERE thread_id = ${threadId}))
              ON CONFLICT (thread_id, node_id) DO NOTHING`,
        ),
      )
      .pipe(Effect.asVoid, Effect.mapError(storageFailure))
  const unlink = (threadId: string, ids: ReadonlyArray<string>) =>
    sql`DELETE FROM workstream_thread_links WHERE thread_id = ${threadId} AND ${sql.in('node_id', ids)}`.pipe(Effect.asVoid, Effect.mapError(storageFailure))
  const threadsOf = (nodeId: string) =>
    sql`SELECT DISTINCT thread_id AS "threadId" FROM workstream_thread_links WHERE node_id = ${nodeId} ORDER BY thread_id`.pipe(
      Effect.flatMap(decodeThreadRows),
      Effect.map(rows => rows.map(row => row.threadId)),
      Effect.mapError(storageFailure),
    )
  return { list, link, unlink, threadsOf }
}
