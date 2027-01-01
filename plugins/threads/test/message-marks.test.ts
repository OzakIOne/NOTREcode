import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { statementPlans } from '@notrecode/storage/testing'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { messagesList, messagesSend } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { alice, createThread, database } from './harness.ts'

const session = 'agent.external.session'
const spent = 'agent.external.spent'
const subagent = 'agent.subagent'
const Marks = Schema.Array(Schema.Struct({ kind: Schema.String, seq: Schema.Number }))

describe("a CLI session's messages are found by their marks", () => {
  it.live('messages stored before the marks are marked in batches, later ones as they are written', () =>
    Effect.gen(function* () {
      const first = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(first, { title: 'One session, long history' })
      const sql = yield* SqlClient.SqlClient
      const marks = Effect.flatMap(
        sql`SELECT kind, seq FROM message_marks WHERE thread_id = ${thread.id} ORDER BY kind, seq`,
        Schema.decodeUnknownEffect(Marks),
      )
      // The database as the version before left it: no marks, and a history longer than one batch.
      yield* sql`DROP TRIGGER message_marks_later_added`
      yield* sql`DROP TRIGGER message_marks_later_removed`
      yield* sql`DROP TRIGGER message_marks_added`
      yield* sql`DROP TRIGGER message_marks_removed`
      yield* sql`DROP TRIGGER message_marks_quote_added`
      yield* sql`DROP TRIGGER message_marks_quote_removed`
      yield* sql`DROP TRIGGER message_marks_extension_added`
      yield* sql`DROP TRIGGER message_marks_extension_removed`
      yield* sql`DROP TABLE message_marks`
      yield* sql`DELETE FROM _migrations WHERE id IN ('021-message-marks', '023-card-and-subagent-marks', '036-quote-marks', '039-extension-marks')`
      const marker = JSON.stringify([
        { _tag: 'Extension', kind: 'fixture.other', data: {} },
        { _tag: 'Extension', kind: session, data: {} },
        { _tag: 'Extension', kind: spent, data: {} },
      ])
      const quoted = JSON.stringify([{ _tag: 'Text', text: `the part "${session}" is only named here` }])
      yield* sql`WITH RECURSIVE n(seq) AS (SELECT 1 UNION ALL SELECT seq + 1 FROM n WHERE seq < 1200)
        INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, chain, correlation_id, at)
        SELECT 'old-' || seq, ${thread.id}, seq, CASE seq WHEN 3 THEN ${marker} WHEN 1100 THEN ${marker} ELSE ${quoted} END,
          '{"id":"alice","kind":"human","installation":null}', NULL, NULL, 'old', seq FROM n`

      const kernel = yield* makeKernelWithBus([threadsPlugin])
      assert.deepStrictEqual(yield* marks, [
        { kind: session, seq: 3 },
        { kind: session, seq: 1100 },
        { kind: spent, seq: 3 },
        { kind: spent, seq: 1100 },
        { kind: 'extension:fixture.other', seq: 3 },
        { kind: 'extension:fixture.other', seq: 1100 },
      ])

      const sent = yield* kernel
        .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Extension', kind: session, data: {} }] })
        .pipe(withInvocation(alice))
      const newest = yield* kernel.invoke(messagesList, { thread: thread.id, extension: session, order: 'desc', limit: 2 })
      assert.deepStrictEqual(
        newest.messages.map(message => message.seq),
        [sent.seq, 1100],
      )
      assert.isNotNull(newest.next, 'an older one is left')
      const older = yield* kernel.invoke(messagesList, { thread: thread.id, extension: session, order: 'desc', limit: 2, cursor: newest.next ?? 0 })
      assert.deepStrictEqual([older.messages.map(message => message.seq), older.next], [[3], null])
      const oldest = yield* kernel.invoke(messagesList, { thread: thread.id, extension: spent, limit: 1 })
      assert.deepStrictEqual(
        oldest.messages.map(message => message.seq),
        [3],
      )

      yield* sql`DELETE FROM messages WHERE thread_id = ${thread.id} AND seq <= 1100`
      assert.deepStrictEqual(yield* marks, [{ kind: session, seq: sent.seq }], 'a message that goes takes its marks with it')
    }).pipe(Effect.provide(database)),
  )

  it.live('the cards and subagent launches of a thread are found without reading its messages', () =>
    Effect.gen(function* () {
      const first = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(first, { title: 'Two cards, long history' })
      const sql = yield* SqlClient.SqlClient
      // The database as the version before left it.
      yield* sql`DROP TRIGGER IF EXISTS message_marks_later_added`
      yield* sql`DROP TRIGGER IF EXISTS message_marks_later_removed`
      yield* sql`DELETE FROM _migrations WHERE id = '023-card-and-subagent-marks'`
      const card = JSON.stringify([{ _tag: 'Text', text: 'Pick one <!--NotreUI root = Button("Go") -->' }])
      const launch = JSON.stringify([{ _tag: 'Extension', kind: subagent, data: {} }])
      const quoted = JSON.stringify([{ _tag: 'Text', text: `"${subagent}" and notreui are only named here` }])
      yield* sql`WITH RECURSIVE n(seq) AS (SELECT 1 UNION ALL SELECT seq + 1 FROM n WHERE seq < 1200)
        INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, chain, correlation_id, at)
        SELECT 'old-' || seq, ${thread.id}, seq, CASE seq WHEN 3 THEN ${card} WHEN 700 THEN ${launch} WHEN 1100 THEN ${card} ELSE ${quoted} END,
          '{"id":"alice","kind":"human","installation":null}', NULL, NULL, 'old', seq FROM n`

      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const sent = yield* kernel
        .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: '<!--notreui root = Button("Later") -->' }] })
        .pipe(withInvocation(alice))
      const seqs = (input: { readonly comment?: string; readonly extension?: string; readonly cursor?: number }, order: 'asc' | 'desc' = 'asc') =>
        Effect.map(kernel.invoke(messagesList, { thread: thread.id, limit: 2, order, ...input }), page => page.messages.map(message => message.seq))
      assert.deepStrictEqual(yield* seqs({ comment: 'notreui' }), [3, 1100])
      assert.deepStrictEqual(yield* seqs({ comment: 'notreui', cursor: 1100 }), [sent.seq])
      assert.deepStrictEqual(yield* seqs({ comment: 'notreui' }, 'desc'), [sent.seq, 1100])
      assert.deepStrictEqual(yield* seqs({ extension: subagent }), [700])
      assert.deepStrictEqual(yield* seqs({ comment: 'notre' }), [3, 1100], 'another name still reads the text')

      // Two unmarked messages get a card behind the triggers' back: a read that still looked at the text would find them.
      yield* sql`UPDATE messages SET parts = ${card} WHERE thread_id = ${thread.id} AND seq IN (5, 6)`
      assert.deepStrictEqual(yield* seqs({ comment: 'notreui' }), [3, 1100], 'the marks answer, not the text')

      yield* sql`DELETE FROM messages WHERE thread_id = ${thread.id} AND seq <= 1100`
      assert.deepStrictEqual(yield* seqs({ comment: 'notreui' }), [sent.seq])
      const left = yield* Effect.flatMap(
        sql`SELECT kind, seq FROM message_marks WHERE thread_id = ${thread.id} ORDER BY kind, seq`,
        Schema.decodeUnknownEffect(Marks),
      )
      assert.deepStrictEqual(left, [{ kind: 'comment:notreui', seq: sent.seq }], 'a message that goes takes its marks with it')
    }).pipe(Effect.provide(database)),
  )

  it.live('the quotes a person sent are found without reading the thread', () =>
    Effect.gen(function* () {
      const first = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(first, { title: 'Two quotes, long history' })
      const sql = yield* SqlClient.SqlClient
      const marks = Effect.flatMap(
        sql`SELECT kind, seq FROM message_marks WHERE thread_id = ${thread.id} ORDER BY kind, seq`,
        Schema.decodeUnknownEffect(Marks),
      )
      // The database as the version before left it.
      yield* sql`DROP TRIGGER IF EXISTS message_marks_quote_added`
      yield* sql`DROP TRIGGER IF EXISTS message_marks_quote_removed`
      yield* sql`DELETE FROM _migrations WHERE id = '036-quote-marks'`
      const quote = JSON.stringify([{ _tag: 'Extension', kind: 'quote', data: {} }])
      const quoted = JSON.stringify([{ _tag: 'Text', text: 'quote' }])
      yield* sql`WITH RECURSIVE n(seq) AS (SELECT 1 UNION ALL SELECT seq + 1 FROM n WHERE seq < 1200)
        INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, chain, correlation_id, at)
        SELECT 'old-' || seq, ${thread.id}, seq, CASE seq WHEN 3 THEN ${quote} WHEN 1100 THEN ${quote} ELSE ${quoted} END,
          '{"id":"alice","kind":"human","installation":null}', NULL, NULL, 'old', seq FROM n`

      const kernel = yield* makeKernelWithBus([threadsPlugin])
      assert.deepStrictEqual(yield* marks, [
        { kind: 'quote', seq: 3 },
        { kind: 'quote', seq: 1100 },
      ])

      const sent = yield* kernel
        .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Extension', kind: 'quote', data: {} }] })
        .pipe(withInvocation(alice))
      const newest = yield* kernel.invoke(messagesList, { thread: thread.id, extension: 'quote', order: 'desc', limit: 2 })
      assert.deepStrictEqual(
        newest.messages.map(message => message.seq),
        [sent.seq, 1100],
      )

      // Two unmarked messages get a quote behind the triggers' back: a read that still looked at the text would find them.
      yield* sql`UPDATE messages SET parts = ${quote} WHERE thread_id = ${thread.id} AND seq IN (5, 6)`
      const oldest = yield* kernel.invoke(messagesList, { thread: thread.id, extension: 'quote', limit: 2 })
      assert.deepStrictEqual(
        oldest.messages.map(message => message.seq),
        [3, 1100],
        'the marks answer, not the text',
      )

      yield* sql`DELETE FROM messages WHERE thread_id = ${thread.id} AND seq <= 1100`
      assert.deepStrictEqual(yield* marks, [{ kind: 'quote', seq: sent.seq }], 'a message that goes takes its marks with it')
    }).pipe(Effect.provide(database)),
  )

  it.live('a page of marked messages is read from the marks in order and ends at its limit', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel, { title: 'Many marks' })
      const sql = yield* SqlClient.SqlClient
      const both = JSON.stringify([
        { _tag: 'Extension', kind: 'fixture.other', data: {} },
        { _tag: 'Extension', kind: 'fixture.other', data: {} },
        { _tag: 'Extension', kind: spent, data: {} },
        { _tag: 'Extension', kind: 'quote', data: {} },
        { _tag: 'Text', text: '<!--notreui root = Button("Go") -->' },
      ])
      yield* sql`WITH RECURSIVE n(seq) AS (SELECT 1 UNION ALL SELECT seq + 1 FROM n WHERE seq < 40)
        INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, chain, correlation_id, at)
        SELECT 'm-' || seq, ${thread.id}, seq, CASE WHEN seq % 2 = 0 THEN ${both} ELSE '[]' END,
          json_object('id', 'alice', 'kind', CASE WHEN seq % 4 = 0 THEN 'human' ELSE 'agent' END, 'installation', NULL), NULL, NULL, 'c' || seq, seq FROM n`

      const absent = kernel.invoke(messagesList, { thread: thread.id, extension: 'comment:notreui', order: 'desc', limit: 1 })
      assert.deepStrictEqual((yield* absent).messages, [], 'comment marks are not extension marks')
      const missingPlans = yield* statementPlans(sql, absent, statement => /message_marks/u.test(statement))
      assert.lengthOf(missingPlans, 1)
      assert.match(missingPlans[0]?.steps[0] ?? '', /message_marks USING PRIMARY KEY/u)

      for (const filter of [
        { extension: spent },
        { comment: 'notreui' },
        { extension: spent, comment: 'notreui' },
        { extension: 'quote' },
        { extension: 'fixture.other' },
      ]) {
        const page = (input: { readonly order: 'asc' | 'desc'; readonly cursor?: number; readonly within?: number; readonly author?: 'human' }) =>
          Effect.map(kernel.invoke(messagesList, { thread: thread.id, limit: 3, ...filter, ...input }), read => read.messages.map(message => message.seq))
        assert.deepStrictEqual(yield* page({ order: 'desc', cursor: 21 }), [20, 18, 16])
        assert.deepStrictEqual(yield* page({ order: 'asc', cursor: 20 }), [22, 24, 26])
        assert.deepStrictEqual(yield* page({ order: 'desc', within: 3 }), [40, 38])
        assert.deepStrictEqual(yield* page({ order: 'desc', author: 'human' }), [40, 36, 32])

        const plans = yield* statementPlans(sql, page({ order: 'desc', cursor: 21 }), statement => /message_marks/u.test(statement))
        assert.lengthOf(plans, 1)
        for (const { steps } of plans) {
          assert.match(steps[0] ?? '', /message_marks USING PRIMARY KEY \(thread_id=\? AND kind=\? AND seq<\?\)/u, 'the marks lead, from the cursor on')
          assert.notInclude(steps.join('\n'), 'TEMP B-TREE', 'a sort would read every mark of the thread first')
        }
      }
    }).pipe(Effect.provide(database)),
  )
})
