import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { Effect, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeStore, migrationLedger, migrations } from '../src/store.ts'

it.effect('checks a taken pool folder by exact path without scanning or sorting the workspace list', () =>
  Effect.gen(function* () {
    yield* migrate({ plugin: migrationLedger, migrations })
    const sql = yield* SqlClient.SqlClient
    const store = makeStore(sql)
    const path = '/pool/a_1'
    yield* store.insert({ thread: 't1', project: '/repo', name: 'one', path, base: 'main', vcs: 'jj', createdAt: 1, repos: [] })
    assert.isFalse(yield* store.isThreadFolder('/pool/a%1'))
    assert.isFalse(yield* store.isThreadFolder('/pool/a_1/sub'))

    const statements: Array<string> = []
    const recording = Tracer.make({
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
    assert.isTrue(yield* store.isThreadFolder(path).pipe(Effect.provideService(Tracer.Tracer, recording)))
    assert.lengthOf(statements, 1)
    const plan = yield* sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statements[0]}`, [path])
    assert.lengthOf(plan, 1)
    assert.match(plan[0]?.detail ?? '', /SEARCH jj_workspaces USING COVERING INDEX .*\(path=\?\)/)
  }).pipe(Effect.provide(temporaryDatabase('workspace-folder.db')), Effect.scoped, Effect.provide(NodeServices.layer)),
)
