import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { type ItemFilter, makeStore, migrations } from '../src/store.ts'
import { aliceRef } from './harness.ts'

const unread = 50

describe('an inbox list that shows few rows', () => {
  // 2026-12-25, live: every page asks for the notices of new machines while it opens, and the empty answer took up to 420 ms.
  it.effect('opens only those, however many there are', () =>
    Effect.gen(function* () {
      yield* migrate({ plugin: 'inbox', migrations })
      const sql = yield* SqlClient.SqlClient
      const store = makeStore({ sql })
      const row = (id: string, input: { readonly kind: string; readonly noticeKind: string | null }) =>
        sql`INSERT INTO inbox_items ${sql.insert({
          id,
          participant: JSON.stringify(aliceRef),
          participant_id: aliceRef.id,
          installation: aliceRef.installation,
          kind: input.kind,
          needs_you: input.kind === 'needsApproval' ? 1 : 0,
          title: id,
          body: '',
          status: 'unread',
          dedupe_key: id,
          created_at: 1,
          updated_at: 1,
          notice_kind: input.noticeKind,
        })}`
      yield* Effect.forEach(Array.from({ length: unread }), (_, index) => row(`row-${index}`, { kind: 'notification', noticeKind: 'runs.done' }))

      const statements: Array<string> = []
      const recording = Tracer.make({
        span: options => {
          const span = new Tracer.NativeSpan(options)
          const attribute = span.attribute.bind(span)
          span.attribute = (key, value) => {
            if (key === 'db.query.text') statements.push(String(value))
            attribute(key, value)
          }
          return span
        },
      })
      const list = (filter: Partial<ItemFilter>) =>
        Effect.map(store.list({ participant: aliceRef, status: 'unread', now: 5, limit: 101, ...filter }), items => items.map(item => item.id))

      const planOf = (filter: Partial<ItemFilter>) =>
        Effect.gen(function* () {
          yield* list(filter).pipe(Effect.provideService(Tracer.Tracer, recording))
          const statement = statements.at(-1) ?? ''

          return yield* sql.unsafe<{ readonly detail: string }>(
            `EXPLAIN QUERY PLAN ${statement}`,
            Array.from(statement.matchAll(/\?/gu), () => 1),
          )
        })
      const indexOf = (filter: Partial<ItemFilter>) => Effect.map(planOf(filter), plan => plan[0]?.detail.match(/USING INDEX (\w+)/u)?.[1])

      /** The rows SQLite opens: those that meet the equalities the plan looks up in its index. The rest of the filter runs on the opened row. */
      const opened = (filter: Partial<ItemFilter>) =>
        Effect.gen(function* () {
          const plan = yield* planOf(filter)
          const lookup = plan[0]?.detail.match(/^SEARCH inbox_items USING INDEX \w+ \((.*)\)$/u)?.[1]
          if (lookup === undefined) return yield* Effect.die(`no index lookup: ${plan.map(step => step.detail).join('; ')}`)
          const terms = new Map([
            ['installation=?', sql`installation IS ${aliceRef.installation}`],
            ['participant_id=?', sql`participant_id = ${aliceRef.id}`],
            ['status=?', sql`status = 'unread'`],
            ['needs_you=?', sql`needs_you = 1`],
            ['thread=?', sql`thread = ${filter.thread ?? null}`],
            ['<expr>=?', filter.view === 'for-you' ? sql`kind = 'mentioned'` : sql`coalesce(notice_kind, kind) = ${filter.kind ?? null}`],
          ])
          const [count] = yield* sql<{ readonly rows: number }>`SELECT COUNT(*) AS rows FROM inbox_items WHERE ${sql.and(
            lookup.split(' AND ').map(name => {
              const term = terms.get(name)
              if (term === undefined) throw new Error(`the test does not know the lookup ${name}`)
              return term
            }),
          )}`

          return count?.rows
        })

      const newMachines = { kind: 'server-clients.new' }
      const needsAction = { status: 'all', view: 'needs-action' } as const
      assert.deepStrictEqual([yield* opened(newMachines), yield* opened(needsAction)], [0, 0])

      yield* row('machine', { kind: 'notification', noticeKind: 'server-clients.new' })
      yield* row('approval', { kind: 'needsApproval', noticeKind: null })
      assert.deepStrictEqual([yield* list(newMachines), yield* list(needsAction)], [['machine'], ['approval']])
      assert.deepStrictEqual([yield* opened(newMachines), yield* opened(needsAction)], [1, 1])

      // Live on 2026-12-25: 315 ms in the read of one list. A tab, a thread, the snoozed and the archived rows opened every row for their few.
      const forYou = { status: 'all', view: 'for-you' } as const
      // An empty For you tab must skip the other tabs' waiting rows.
      assert.deepStrictEqual(yield* list(forYou), [])
      assert.strictEqual(yield* indexOf(forYou), 'inbox_items_by_tab')
      assert.strictEqual(yield* opened(forYou), 0)

      const thread = { thread: 't1' }
      yield* row('mention', { kind: 'mentioned', noticeKind: null })
      yield* sql`UPDATE inbox_items SET thread = 't1' WHERE id = 'mention'`
      assert.deepStrictEqual([yield* list(forYou), yield* list(thread)], [['mention'], ['mention']])
      assert.deepStrictEqual([yield* opened(forYou), yield* opened(thread)], [1, 1])
      // These two indexes hold nothing but the rows their list shows.
      assert.deepStrictEqual(
        [yield* indexOf({ status: 'all', view: 'snoozed' }), yield* indexOf({ status: 'all', view: 'archived' })],
        ['inbox_items_snoozed', 'inbox_items_archived'],
      )
    }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: ':memory:' }))), Effect.scoped),
  )
})
