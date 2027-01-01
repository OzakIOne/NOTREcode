import { canonicalJson } from '@notrecode/runtime-contracts/key-identity'
import type { Migration } from '@notrecode/storage'
import { participantKinds } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  type Comment,
  type CommentOwner,
  ownerKey,
  type CommentAnchor,
  type CommentAuthor,
  CommentStorageFailure,
  CommentMetadata,
  CommentKeyConflict,
} from './contracts.ts'

/**
 * The comments in this plugin's own SQLite table, apart from the thread's messages: the agent loop reads messages, so it
 * never reads a comment. Nothing is deleted: resolving sets a column, and reopening clears it; an edit keeps the words
 * it replaced in `comment_edits` (history is kept, not rewritten).
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-comments',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE comments (
            id TEXT PRIMARY KEY,
            thread TEXT NOT NULL,
            anchor_kind TEXT NOT NULL,
            anchor_id TEXT NOT NULL,
            excerpt TEXT NOT NULL,
            parent TEXT,
            author TEXT NOT NULL,
            text TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            resolved_at INTEGER,
            resolved_by TEXT
          )`,
          sql`CREATE INDEX comments_by_thread ON comments (thread, created_at)`,
        ]),
      ),
    ),
  },
  {
    // M13: the digest of the anchored content, so a line edited since reads Outdated. Older rows keep '' (unknown).
    id: '002-anchor-rev',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.asVoid(sql`ALTER TABLE comments ADD COLUMN rev TEXT NOT NULL DEFAULT ''`)),
  },
  {
    // An author edits a comment: it reads edited, and each earlier version of its words stays in its own row.
    id: '003-edits',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`ALTER TABLE comments ADD COLUMN edited_at INTEGER`,
          sql`CREATE TABLE comment_edits (
            comment TEXT NOT NULL,
            thread TEXT NOT NULL,
            text TEXT NOT NULL,
            replaced_at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX comment_edits_by_comment ON comment_edits (comment, replaced_at)`,
        ]),
      ),
    ),
  },
  {
    // migration-guard-allow: people write comments by hand, so both tables stay small.
    id: '004-comment-owners',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE comments RENAME COLUMN thread TO owner`
      yield* sql`ALTER TABLE comment_edits RENAME COLUMN thread TO owner`
      yield* sql`UPDATE comments SET owner = 'thread:' || owner`
      yield* sql`UPDATE comment_edits SET owner = 'thread:' || owner`
    }),
  },
  {
    // migration-guard-allow: people write comments by hand, so the table stays small.
    id: '005-comment-metadata',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE comments ADD COLUMN metadata TEXT`
      yield* sql`ALTER TABLE comments ADD COLUMN metadata_key TEXT`
      yield* sql`CREATE UNIQUE INDEX comments_by_metadata_key ON comments (owner, anchor_kind, metadata_key) WHERE metadata_key IS NOT NULL`
    }),
  },
]

const Author = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(participantKinds),
  installation: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
})
const AuthorJson = Schema.fromJsonString(Author)

const CommentRow = Schema.Struct({
  metadata: Schema.NullOr(Schema.fromJsonString(CommentMetadata)),
  id: Schema.String,

  // A kind a plugin declares, or one nobody declares (stored and listed all the same): any non-empty name.
  anchor_kind: Schema.NonEmptyString,
  anchor_id: Schema.String,
  excerpt: Schema.String,
  rev: Schema.String,
  parent: Schema.NullOr(Schema.String),
  author: AuthorJson,
  text: Schema.String,
  created_at: Schema.Number,
  edited_at: Schema.NullOr(Schema.Number),
  resolved_at: Schema.NullOr(Schema.Number),
  resolved_by: Schema.NullOr(AuthorJson),
})

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(CommentRow))
const encodeAuthor = Schema.encodeEffect(AuthorJson)

const storageFailure = (cause: { readonly message: string }) =>
  new CommentStorageFailure({
    message: `the comments could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry; the comments are unchanged.',
  })

/** A stored comment, without its anchor's state: that is worked out on each read, against the content as it is now. */
export type StoredComment = Omit<Comment, 'anchorState'>

const toComment = (row: typeof CommentRow.Type, owner: CommentOwner): StoredComment => ({
  ...(row.metadata === null ? {} : { metadata: row.metadata }),
  id: row.id,
  ...owner,
  anchor: { kind: row.anchor_kind, id: row.anchor_id, excerpt: row.excerpt, rev: row.rev } satisfies CommentAnchor,
  parent: row.parent,
  author: row.author,
  text: row.text,
  createdAt: row.created_at,
  editedAt: row.edited_at,
  resolvedAt: row.resolved_at,
  resolvedBy: row.resolved_by,
})

const metadataKey = (metadata: Comment['metadata'], fields: readonly string[] | undefined) => {
  if (metadata === undefined || fields === undefined) return null
  const values: Schema.Json[] = []
  for (const field of fields) {
    const value = metadata[field]
    if (!Object.hasOwn(metadata, field) || value === undefined || value === null) return null
    values.push(value)
  }
  return canonicalJson(values)
}

export const makeStore = (sql: SqlClient.SqlClient) => ({
  /** One owner's comments, oldest first. */
  list: (owner: CommentOwner): Effect.Effect<ReadonlyArray<StoredComment>, CommentStorageFailure> =>
    sql`SELECT id, metadata, anchor_kind, anchor_id, excerpt, rev, parent, author, text, created_at, edited_at, resolved_at, resolved_by
        FROM comments WHERE owner = ${ownerKey(owner)} ORDER BY created_at ASC, id ASC`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map(rows => rows.map(row => toComment(row, owner))),
      Effect.mapError(storageFailure),
    ),

  insert: (comment: StoredComment, fields?: readonly string[]) =>
    Effect.gen(function* () {
      const author = yield* encodeAuthor(comment.author).pipe(Effect.mapError(storageFailure))
      const metadata = comment.metadata === undefined ? null : canonicalJson(comment.metadata)
      const key = metadataKey(comment.metadata, fields)
      const inserted =
        yield* sql`INSERT INTO comments (id, owner, anchor_kind, anchor_id, excerpt, rev, parent, author, text, created_at, metadata, metadata_key)
        VALUES (${comment.id}, ${ownerKey(comment)}, ${comment.anchor.kind}, ${comment.anchor.id}, ${comment.anchor.excerpt}, ${comment.anchor.rev}, ${comment.parent},
                ${author}, ${comment.text}, ${comment.createdAt}, ${metadata}, ${key})
        ON CONFLICT (owner, anchor_kind, metadata_key) WHERE metadata_key IS NOT NULL DO NOTHING RETURNING id`.pipe(Effect.mapError(storageFailure))
      if (inserted.length === 0)
        return yield* new CommentKeyConflict({
          message: `A ${comment.anchor.kind} comment already uses this combination of ${fields?.join(', ')}.`,
          hint: 'Use comments.list with these metadata fields to find the existing comment, or supply a different key.',
        })
    }),

  /** Gives a comment new words, keeping the words it had in `comment_edits`, both in one transaction. */
  edit: (input: { readonly owner: string; readonly id: string; readonly text: string; readonly at: number }): Effect.Effect<void, CommentStorageFailure> =>
    sql
      .withTransaction(
        Effect.all([
          sql`INSERT INTO comment_edits (comment, owner, text, replaced_at)
            SELECT id, owner, text, ${input.at} FROM comments WHERE id = ${input.id} AND owner = ${input.owner}`,
          sql`UPDATE comments SET text = ${input.text}, edited_at = ${input.at} WHERE id = ${input.id} AND owner = ${input.owner}`,
        ]),
      )
      .pipe(Effect.asVoid, Effect.mapError(storageFailure)),

  /** Sets or clears a discussion's resolution on its first comment. */
  resolve: (input: {
    readonly owner: string
    readonly id: string
    readonly resolved: { readonly at: number; readonly by: CommentAuthor } | null
  }): Effect.Effect<void, CommentStorageFailure> =>
    Effect.gen(function* () {
      const by = input.resolved === null ? null : yield* encodeAuthor(input.resolved.by)
      yield* sql`UPDATE comments SET resolved_at = ${input.resolved?.at ?? null}, resolved_by = ${by}
        WHERE id = ${input.id} AND owner = ${input.owner} AND parent IS NULL`
    }).pipe(Effect.mapError(storageFailure)),
})

export type CommentStore = ReturnType<typeof makeStore>
