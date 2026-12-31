import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { Effect, Option, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeStore, type NewMail } from '../src/store.ts'

/**
 * `agents.read` lists a mailbox newest first. Answers and reports arrive inside one millisecond often enough that
 * `created_at` ties, and their ids are random, so the read settles the tie on the order the rows were written
 * (`rowid`), never on the id: a tie broken on the id lists an older answer above a newer one, differently on every run.
 */

/** One queued mail to `thread:t1`, its id chosen by the test so a tie broken on the id gives a known wrong order. */
const mail = (id: string, body: string, at: number): NewMail => ({
  id,
  from: { id: 'did:key:peer1', kind: 'agent' },
  fromThread: null,
  to: 'thread:t1',
  toKind: 'thread',
  agent: null,
  body,
  replyTo: 'm-asked',
  parent: null,
  depth: 1,
  state: 'queued',
  reason: null,
  at,
})

const recordStatements = (statements: Array<string>) =>
  Tracer.make({
    span: options => {
      const span = new Tracer.NativeSpan(options)
      const attribute = span.attribute.bind(span)
      span.attribute = (key, value) => {
        if (key === 'db.query.text' && typeof value === 'string') statements.push(value)
        attribute(key, value)
      }
      return span
    },
  })

describe('the agent mail store', () => {
  it.effect('lists what a thread was sent and has not read, posted or not, and nothing it read', () =>
    Effect.gen(function* () {
      const store = yield* makeStore
      yield* Effect.forEach(['not-posted', 'posted', 'was-read'], id => store.insert(mail(id, id, 1_000)), { discard: true })
      yield* store.insert({ ...mail('elsewhere', 'elsewhere', 1_000), to: 'thread:t2' })
      // Sent to an agent, not to the thread: only the queue it waits in says which thread it is for.
      yield* store.insert({ ...mail('in-queue', 'in-queue', 1_000), to: 'agent:beta', toKind: 'agent' })
      yield* store.waits({ id: 'in-queue', thread: 't1', agent: 'beta', queuedId: 'row-1' })
      yield* Effect.forEach(
        ['posted', 'was-read'],
        id => store.delivered({ id, thread: 't1', agent: null, messageId: `message-${id}`, messageSeq: 1, runId: null, at: 2_000 }),
        { discard: true },
      )
      yield* store.read({ id: 'was-read', runId: null, at: 3_000 })

      const sql = yield* SqlClient.SqlClient
      const statements: Array<string> = []
      const recording = recordStatements(statements)
      const queued = yield* store.queuedFor(['t1']).pipe(Effect.provideService(Tracer.Tracer, recording))
      const posted = yield* store.postedUnread(['t1']).pipe(Effect.provideService(Tracer.Tracer, recording))

      assert.deepStrictEqual(queued.map(found => found.id).toSorted(), ['in-queue', 'not-posted'])
      assert.deepStrictEqual(posted, [{ id: 'posted', thread: 't1' }])
      assert.deepStrictEqual(yield* store.queuedFor([]), [])
      assert.deepStrictEqual(yield* store.postedUnread([]), [])

      // 2026-12-24: every mail these threads ever got was read, bodies included: 1.4 s for one list of subagents.
      const plans = yield* Effect.forEach(statements, (statement, index) =>
        sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statement}`, index === 0 ? ['t1', 'thread:t1'] : ['t1']),
      )
      assert.deepStrictEqual(
        plans.map(plan => plan.map(step => step.detail)),
        [['SCAN agent_mail USING INDEX agent_mail_queued'], ['SEARCH agent_mail USING COVERING INDEX agent_mail_unread (thread=?)']],
      )
    }).pipe(Effect.provide(temporaryDatabase('agent-mail.db')), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a turn reads every mail its prompt reached, also one whose delivery is written after the turn answered', () =>
    Effect.gen(function* () {
      const store = yield* makeStore
      yield* Effect.forEach(['before', 'late', 'after', 'other'], id => store.insert(mail(id, id, 1_000)), { discard: true })
      const deliver = (id: string, seq: number, thread = 't1') =>
        store.delivered({ id, thread, agent: null, messageId: `message-${id}`, messageSeq: seq, runId: null, at: 2_000 })
      yield* deliver('before', 4)
      yield* deliver('after', 6)
      yield* deliver('other', 4, 't2')

      yield* store.readThrough({ thread: 't1', through: 5, runId: 'run-1', at: 3_000 })
      yield* deliver('late', 5)
      // A late output of an earlier turn names a lower prompt: it takes nothing back.
      yield* store.readThrough({ thread: 't1', through: 2, runId: 'run-0', at: 4_000 })

      const states = yield* Effect.forEach(['before', 'late', 'after', 'other'], id => store.get(id))
      assert.deepStrictEqual(
        states.map(found => Option.getOrUndefined(Option.map(found, ({ state, runId, readAt }) => ({ state, runId, readAt })))),
        [
          { state: 'read', runId: 'run-1', readAt: 3_000 },
          { state: 'read', runId: 'run-1', readAt: 3_000 },
          { state: 'delivered', runId: null, readAt: null },
          { state: 'delivered', runId: null, readAt: null },
        ],
      )
      assert.deepStrictEqual(yield* store.notLookedUp(['t1', 't2']), [], 'mail delivered since the record is kept needs no look-up')
    }).pipe(Effect.provide(temporaryDatabase('agent-mail.db')), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('resolves a local reply address from the id index without opening message bodies', () =>
    Effect.gen(function* () {
      const store = yield* makeStore
      const sql = yield* SqlClient.SqlClient
      yield* store.insert(mail('abcdefgh-one', 'first', 1_000))
      yield* store.insert(mail('abcdefgh-two', 'second', 1_000))
      const statements: Array<string> = []
      const recording = recordStatements(statements)
      const matches = yield* store.matching('abcdefgh').pipe(Effect.provideService(Tracer.Tracer, recording))
      assert.strictEqual(statements.length, 1)
      const plan = yield* sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statements[0]}`, ['abcdefgh', 'abcdefgh\uffff'])
      assert.include(plan.map(row => row.detail).join(' '), 'COVERING INDEX')
      assert.deepStrictEqual(matches, ['abcdefgh-one', 'abcdefgh-two'])
      yield* store.insert({ ...mail('abcdefgh-three', 'third', 1_000), to: 'human:reader', toKind: 'human' })
      assert.deepStrictEqual(yield* store.matching('abcdefgh', 'reader'), ['abcdefgh-three'])
      assert.deepStrictEqual(yield* store.matching('abcdefgh', 'did:key:peer1'), ['abcdefgh-one', 'abcdefgh-three', 'abcdefgh-two'])
      assert.deepStrictEqual(yield* store.matching('abcdefgh', 'other'), [])
    }).pipe(Effect.provide(temporaryDatabase('agent-mail.db')), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('counts the answers to a mail without reading the other mails', () =>
    Effect.gen(function* () {
      const store = yield* makeStore
      const sql = yield* SqlClient.SqlClient
      yield* Effect.forEach(['first', 'second'], id => store.insert(mail(id, id, 1_000)), { discard: true })
      yield* store.insert({ ...mail('refused', 'refused', 1_000), state: 'refused' })
      yield* store.insert({ ...mail('elsewhere', 'elsewhere', 1_000), replyTo: 'm-other' })

      const statements: Array<string> = []
      const recording = recordStatements(statements)
      assert.strictEqual(yield* store.answersTo('m-asked').pipe(Effect.provideService(Tracer.Tracer, recording)), 2)

      // 2026-12-24: 14,159 mails were read to count the answers to one, 123 ms from a cold disk.
      assert.strictEqual(statements.length, 1)
      const plan = yield* sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statements[0]}`, ['m-asked'])
      assert.deepStrictEqual(
        plan.map(step => step.detail),
        ['SEARCH agent_mail USING INDEX agent_mail_replies (reply_to=?)'],
      )
    }).pipe(Effect.provide(temporaryDatabase('agent-mail.db')), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a same-millisecond burst lists newest first, the tie broken by the order the rows were written', () =>
    Effect.gen(function* () {
      const store = yield* makeStore
      // Written oldest to newest with ids that sort the other way round: `answer 1` has the highest id, so a read that
      // broke the tie on the id would list it first and call the oldest answer the newest.
      yield* Effect.forEach(
        [
          ['z', 'answer 1'],
          ['y', 'answer 2'],
          ['x', 'answer 3'],
        ] as const,
        ([id, body]) => store.insert(mail(id, body, 1_000)),
        { discard: true },
      )

      const listed = yield* store.list({ any: [{ column: 'to_address', value: 'thread:t1' }], thread: undefined, state: undefined, limit: 10 })

      assert.deepStrictEqual(
        listed.map(found => found.body),
        ['answer 3', 'answer 2', 'answer 1'],
        'the row written last is the newest, whatever its id',
      )
    }).pipe(Effect.provide(temporaryDatabase('agent-mail.db')), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('reads a mailbox by its addresses, newest first, without reading the other mails', () =>
    Effect.gen(function* () {
      const store = yield* makeStore
      const sql = yield* SqlClient.SqlClient
      yield* Effect.forEach([1, 2, 3], n => store.insert(mail(`to-${n}`, `to ${n}`, n * 1_000)), { discard: true })
      yield* store.insert({ ...mail('sent', 'sent', 2_500), to: 'thread:t2', from: { id: 'me', kind: 'agent' } })
      // Reaches the mailbox by two of its addresses and is listed once.
      yield* store.insert({ ...mail('both', 'both', 1_500), from: { id: 'me', kind: 'agent' } })
      yield* store.insert({ ...mail('elsewhere', 'elsewhere', 9_000), to: 'thread:t3' })
      yield* store.insert({ ...mail('refused', 'refused', 8_000), state: 'refused' })
      const any = [
        { column: 'agent', value: 'claude' },
        { column: 'thread', value: 't1' },
        { column: 'to_address', value: 'thread:t1' },
        { column: 'from_id', value: 'me' },
      ] as const

      const statements: Array<string> = []
      const recording = recordStatements(statements)
      const listed = yield* store.list({ any, thread: undefined, state: 'queued', limit: 4 }).pipe(Effect.provideService(Tracer.Tracer, recording))
      assert.deepStrictEqual(
        listed.map(found => found.id),
        ['to-3', 'sent', 'to-2', 'both'],
      )

      const [statement = ''] = statements
      const plan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${statement}`,
        Array.from({ length: statement.split('?').length - 1 }, () => 1),
      )
      assert.deepStrictEqual(
        plan.map(step => step.detail).filter(detail => detail.startsWith('SCAN agent_mail')),
        [],
      )
      assert.deepStrictEqual(plan.flatMap(step => /INDEX (agent_mail_\w+)/u.exec(step.detail)?.[1] ?? []).toSorted(), [
        'agent_mail_agent_newest',
        'agent_mail_from_newest',
        'agent_mail_thread',
        'agent_mail_to_newest',
      ])

      // The filters are answered by the index too: only the mails listed are opened, by their rowid.
      yield* store.list({ any, thread: 't1', state: 'refused', limit: 4 }).pipe(Effect.provideService(Tracer.Tracer, recording))
      const filtered = statements.at(-1) ?? ''
      const steps = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${filtered}`,
        Array.from({ length: filtered.split('?').length - 1 }, () => 1),
      )
      assert.deepStrictEqual(
        steps.map(step => step.detail).filter(detail => detail.startsWith('SEARCH agent_mail') && !detail.includes('COVERING INDEX')),
        ['SEARCH agent_mail USING INTEGER PRIMARY KEY (rowid=?)'],
      )

      // Every mailbox at once (a person's `All`) has no address: the date's index gives the newest, never the whole table.
      for (const state of [undefined, 'queued'] as const) {
        const every = yield* store.list({ any: [], thread: undefined, state, limit: 2 }).pipe(Effect.provideService(Tracer.Tracer, recording))
        assert.deepStrictEqual(
          every.map(found => found.id),
          state === undefined ? ['elsewhere', 'refused'] : ['elsewhere', 'to-3'],
        )
        const newest = statements.at(-1) ?? ''
        const read = yield* sql.unsafe<{ readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${newest}`,
          Array.from({ length: newest.split('?').length - 1 }, () => 1),
        )
        assert.strictEqual(read[0]?.detail, 'SCAN agent_mail USING INDEX agent_mail_newest')
      }
    }).pipe(Effect.provide(temporaryDatabase('agent-mail.db')), Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
