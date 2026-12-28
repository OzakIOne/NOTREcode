import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Logger, Option, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { messagesList, type MessagePart, threadsArchive, threadsSearch } from '../src/contracts.ts'
import { threadsArchiveMessages } from '../src/message-archive-contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { makeMessageArchive } from '../src/message-archive.ts'
import { createThread, database, send } from './harness.ts'

/** The database file plus the file system the archive writes beside it. */
const onDisk = Layer.mergeAll(database, NodeFileSystem.layer, NodePath.layer)

const background = JSON.stringify({ id: 'agent-loop', kind: 'service', installation: null })

const stopped: ReadonlyArray<MessagePart> = [{ _tag: 'Text', text: 'stopped a background command: pnpm harbour.', redacted: 'stopped a background command.' }]

const DecodeCount = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ n: Schema.Number })]))

const DecodeRecords = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ thread_id: Schema.String, file: Schema.String, shown_words: Schema.Number })))

const storedText = 'stopped a background command: pnpm harbour.'

/** Background command messages of a thread, stored with their stored words in the search entries, as written before the shown-words column. */
const storeBackground = (sql: SqlClient.SqlClient, thread: string, count: number) =>
  Effect.forEach(
    Array.from({ length: count }, (_, index) => index + 1),
    seq =>
      Effect.gen(function* () {
        const id = `${thread}-s${seq}`
        yield* sql`INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at)
          VALUES (${id}, ${thread}, ${seq}, ${JSON.stringify(stopped)}, ${background}, NULL, 'corr', 1000)`
        yield* sql`INSERT INTO thread_search_entries (id, thread_id, kind, text) VALUES (${id}, ${thread}, 'message', 'stopped a background command: pnpm harbour.')`
      }),
    { discard: true },
  )

/** A thread with three background command messages moved to a segment a month later; its newest message stays. */
const archiveBackground = (kernel: KernelShape, title: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const thread = yield* createThread(kernel, { title })
    yield* storeBackground(sql, thread.id, 3)
    yield* send(kernel, thread.id, 'gamma newest')
    yield* kernel.invoke(threadsArchive, { thread: thread.id })
    yield* TestClock.adjust('31 days')
    yield* kernel.invoke(threadsArchiveMessages, { apply: true })
    // A segment written before the shown-words column: its words are the stored ones until the background hold corrects them.
    yield* sql`UPDATE thread_cold_messages SET shown_words = 0 WHERE thread_id = ${thread.id}`
    // The walk of the 31 days corrected the entries before the archive: they go back to the stored words, so the hold is what corrects them.
    yield* sql`UPDATE thread_search_entries SET text = ${storedText} WHERE id LIKE ${`${thread.id}-s%`} AND kind = 'message'`

    return thread.id
  })

const records = Effect.flatMap(SqlClient.SqlClient, sql =>
  Effect.flatMap(sql`SELECT thread_id, file, shown_words FROM thread_cold_messages ORDER BY thread_id`, DecodeRecords),
)

/** The texts the search entries of a thread's background command messages hold. */
const entryTextsOf = (thread: string) =>
  Effect.flatMap(SqlClient.SqlClient, sql => sql<{ text: string }>`SELECT text FROM thread_search_entries WHERE id LIKE ${`${thread}-s%`} AND kind = 'message'`)

const shownOf = (thread: string) => Effect.map(records, rows => rows.find(row => row.thread_id === thread)?.shown_words)

const hitsFor = (kernel: KernelShape, query: string, asRedacted: boolean) =>
  kernel.invoke(threadsSearch, asRedacted ? { query, includeArchived: true, asRedacted: true } : { query, includeArchived: true })

/** The segment's path: `archive/threads` beside the database file. */
const segmentPath = (file: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const path = yield* Path.Path
    const [main] = yield* Effect.flatMap(
      sql`SELECT file FROM pragma_database_list WHERE name = 'main'`,
      Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ file: Schema.String })])),
    )

    return path.join(path.dirname(main.file), 'archive', 'threads', file)
  })

const holdBackground = Effect.gen(function* () {
  const archive = yield* makeMessageArchive()
  assert.isTrue(Option.isSome(archive), 'a file database has an archive')

  return Option.getOrThrow(archive)
})

describe('threads search keeps the shown words of archived background commands', () => {
  it.effect('an owner finds the stored words of an archived background command right after the start', () =>
    Effect.gen(function* () {
      const first = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* archiveBackground(first, 'Background work')
      const started = yield* makeKernelWithBus([threadsPlugin])

      const owner = yield* hitsFor(started, 'harbour', false)
      assert.include(
        owner.hits.map(hit => hit.thread.id),
        thread,
        'the owner reads everything, before the background hold has run',
      )
    }).pipe(Effect.provide(onDisk)),
  )

  it.effect('a reader without approve finds no word of such a thread, the same answer as for a word nowhere', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      yield* archiveBackground(kernel, 'Background work')

      const stored = yield* hitsFor(kernel, 'harbour', true)
      const nowhere = yield* hitsFor(kernel, 'zzqxnowhere', true)
      assert.deepStrictEqual(stored.hits, [])
      assert.deepStrictEqual(stored, nowhere, 'the answer does not tell that the word is stored')
    }).pipe(Effect.provide(onDisk)),
  )

  it.effect('after the background hold, a reader finds the shown words of the archived thread and not the stored ones', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* archiveBackground(kernel, 'Background work')
      const before = yield* entryTextsOf(thread)
      assert.isTrue(before.length > 0 && before.every(row => row.text === storedText), 'the entries hold the stored words before the hold')
      const archive = yield* holdBackground
      yield* archive.holdShownWords()

      assert.strictEqual(yield* shownOf(thread), 1)
      const reader = yield* hitsFor(kernel, 'stopped', true)
      assert.deepStrictEqual(
        reader.hits.map(hit => [hit.thread.id, hit.snippet.includes('stopped a background command.'), hit.snippet.includes('pnpm')]),
        [[thread, true, false]],
      )
      assert.deepStrictEqual((yield* hitsFor(kernel, 'harbour', true)).hits, [])
    }).pipe(Effect.provide(onDisk)),
  )

  it.effect('a hold cut between two segments goes on with the second and never reads the first again', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      yield* archiveBackground(kernel, 'First')
      yield* archiveBackground(kernel, 'Second')
      const archive = yield* holdBackground

      yield* Effect.exit(archive.holdShownWords({ rest: Effect.interrupt }))
      const [done] = (yield* records).filter(row => row.shown_words === 1)
      assert.isDefined(done, 'the first segment was finished before the cut')

      // Gone from disk: a second read of it would fail and say so.
      const logged: Array<string> = []
      yield* Effect.gen(function* () {
        const path = yield* segmentPath(done.file)
        yield* fs.remove(path)
        yield* archive.holdShownWords()
      }).pipe(Effect.provide(Logger.layer([Logger.make(entry => void logged.push(String(entry.message)))])))

      assert.deepStrictEqual(
        (yield* records).map(row => row.shown_words),
        [1, 1],
      )
      assert.isFalse(
        logged.some(line => line.includes(done.thread_id)),
        'the finished segment was not read again',
      )
    }).pipe(Effect.provide(onDisk)),
  )

  it.effect('a thread restored before its background hold is corrected by the restore', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* archiveBackground(kernel, 'Background work')
      const before = yield* entryTextsOf(thread)
      assert.isTrue(before.length > 0 && before.every(row => row.text === storedText), 'the entries hold the stored words before the restore')

      // Opening the thread moves its messages back into the database.
      yield* kernel.invoke(messagesList, { thread })
      assert.strictEqual(
        (yield* Effect.flatMap(SqlClient.SqlClient, sql => Effect.flatMap(sql`SELECT COUNT(*) AS n FROM thread_cold_messages`, DecodeCount)))[0].n,
        0,
        'the record went with the restore',
      )
      assert.deepStrictEqual((yield* hitsFor(kernel, 'harbour', false)).hits, [], 'the owner reads the shown words now')
      const reader = yield* hitsFor(kernel, 'stopped', true)
      assert.strictEqual(reader.hits.length, 1)
      assert.include(reader.hits[0]?.snippet ?? '', 'stopped a background command.')
    }).pipe(Effect.provide(onDisk)),
  )

  it.effect('a segment that cannot be read is logged with its thread, and the others go on', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const broken = yield* archiveBackground(kernel, 'Broken')
      const sound = yield* archiveBackground(kernel, 'Sound')
      const [record] = (yield* records).filter(row => row.thread_id === broken)
      assert.isDefined(record)
      yield* fs.writeFileString(yield* segmentPath(record.file), 'not a segment\n')
      const archive = yield* holdBackground

      const logged: Array<string> = []
      yield* archive.holdShownWords().pipe(Effect.provide(Logger.layer([Logger.make(entry => void logged.push(String(entry.message)))])))

      assert.strictEqual(yield* shownOf(broken), 0, 'the unreadable segment stays as it is')
      assert.strictEqual(yield* shownOf(sound), 1)
      assert.isTrue(
        logged.some(line => line.includes(broken)),
        'the unreadable segment is named by its thread',
      )
    }).pipe(Effect.provide(onDisk)),
  )
})
