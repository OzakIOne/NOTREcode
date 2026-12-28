import { assert, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { migrations } from '../src/plugin.ts'
import { makeWatchStore } from '../src/store.ts'

it.effect('a notice recorded before notices could stay open is never sent again', () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* migrate({ plugin: 'thread-notify', migrations: migrations.slice(0, 3) })
    yield* sql`INSERT INTO thread_turn_notices (run_id, subscriber_thread, target_thread, claimed_at) VALUES ('run-1', 'lead', 'child', 1)`
    assert.deepEqual(yield* migrate({ plugin: 'thread-notify', migrations }), ['004-thread-notify-unfinished', '005-thread-notify-acts-for'])

    const store = makeWatchStore(sql)
    const notice = { key: 'run-1', target: 'child', subscriber: 'lead', text: 'done', kind: 'turn', wake: true, data: {} }
    assert.deepEqual(yield* store.unfinishedNotices, [])
    assert.isNull(yield* store.openNotice({ notice, at: 2 }), 'a run told again after the restart')

    const next = { ...notice, key: 'run-2' }
    assert.deepEqual(yield* store.openNotice({ notice: next, at: 3 }), next)
    assert.deepEqual(yield* store.unfinishedNotices, [next])
    yield* store.noticeDone({ notice: next, messageId: 'message-1', at: 4 })
    assert.deepEqual(yield* store.unfinishedNotices, [])
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' }))),
)
