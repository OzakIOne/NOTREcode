import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { migrations } from '../src/store.ts'

/**
 * `020-ai-accounts-sticky-set-by` records who set a thread's account pin. A pin an older build wrote keeps no author, so it
 * reads as set by an agent: the delegation sweep holds a stopped child only for a pin a person set.
 */
const setByMigration = '020-ai-accounts-sticky-set-by'

describe('the pin author migration', () => {
  it.effect('reads a pin written before the author column as set by an agent, and keeps its pin', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const index = migrations.findIndex(migration => migration.id === setByMigration)
      assert.isAbove(index, 0, 'the migration is in the list, after the ones an old home already ran')

      // An old home: the schema and one pin written before the change.
      yield* migrate({ plugin: 'ai-accounts', migrations: migrations.slice(0, index) })
      yield* sql`INSERT INTO ai_accounts ${sql.insert({
        id: 'claude-one',
        kind: 'claude',
        display_name: 'Claude one',
        host: 'local',
        profile_dir: null,
        profile_owned: 0,
        secret: null,
        provider: null,
        enabled: 1,
        priority: 0,
        labels: '[]',
        allow_extra_usage: 0,
        created_at: 0,
      })}`
      yield* sql`INSERT INTO ai_accounts_sticky (thread_id, kind, account_id, pinned) VALUES ('t1', 'claude', 'claude-one', 1)`

      // The upgrade: the pending migration runs on the old row.
      const applied = yield* migrate({ plugin: 'ai-accounts', migrations })
      assert.include(applied, setByMigration)

      const rows = yield* sql<{ readonly account_id: string; readonly pinned: number; readonly set_by: string }>`
        SELECT account_id, pinned, set_by FROM ai_accounts_sticky WHERE thread_id = 't1'`
      assert.deepStrictEqual(rows, [{ account_id: 'claude-one', pinned: 1, set_by: 'agent' }], 'an old pin is still a pin, set by an agent')
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer))),
  )
})
