import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { migrate } from '@notrecode/storage'
import { statementPlans } from '@notrecode/storage/testing'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import type { Checkpoint } from '../src/contracts.ts'
import { makeStore, migrations } from '../src/store.ts'

const database = temporaryDatabase('checkpoints.db')

const checkpoint = (id: string, threadId: string, createdAt: number): Checkpoint => ({
  id,
  threadId,
  messageSeq: 0,
  runId: null,
  kind: 'blobs',
  project: null,
  workspacePath: null,
  jjOperationId: null,
  jjChangeId: null,
  jjCommitId: null,
  repos: [],
  fileCount: 0,
  byteCount: 0,
  truncated: false,
  label: null,
  createdAt,
})

/** A checkpoint of files given as path to content; the content stands for its own hash. */
const snapshot = (id: string, threadId: string, createdAt: number, files: Readonly<Record<string, string>>) => ({
  checkpoint: checkpoint(id, threadId, createdAt),
  files: Object.entries(files).map(([path, hash]) => ({ path, hash, size: 1 })),
  blobs: [...new Set(Object.values(files))].map(hash => ({ hash, bytes: Uint8Array.of(1) })),
})

/**
 * Past its limit, a thread drops its oldest checkpoint on every turn, and each time the store compared every blob it
 * had with every file of every checkpoint, even when the dropped one held no file (2026-12-23).
 */
describe('the blobs a dropped checkpoint leaves behind', () => {
  it.effect('go when nothing else uses them, and stay when another checkpoint or thread does', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'checkpoints', migrations })
      const store = makeStore(sql, { maxPerThread: 1 })
      yield* store.insert(snapshot('other', 't-other', 1, { 'x.txt': 'shared' }))
      yield* store.insert(snapshot('first', 't', 2, { 'a.txt': 'same', 'b.txt': 'old', 'c.txt': 'shared' }))
      yield* store.insert(snapshot('second', 't', 3, { 'a.txt': 'same', 'b.txt': 'new' }))
      assert.deepStrictEqual(yield* sql`SELECT hash FROM checkpoint_blobs ORDER BY hash`, [{ hash: 'new' }, { hash: 'same' }, { hash: 'shared' }])
      assert.deepStrictEqual(yield* sql`SELECT DISTINCT checkpoint_id AS id FROM checkpoint_files ORDER BY id`, [{ id: 'other' }, { id: 'second' }])
    }).pipe(Effect.provide(database)),
  )

  it.effect('are not looked for when the dropped checkpoint held no file', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'checkpoints', migrations })
      const store = makeStore(sql, { maxPerThread: 1 })
      yield* store.insert(snapshot('first', 't', 1, {}))
      const plans = yield* statementPlans(sql, store.insert(snapshot('second', 't', 2, {})), statement => statement.includes('checkpoint_'))
      assert.deepStrictEqual(
        plans.filter(plan => plan.statement.includes('checkpoint_blobs')),
        [],
      )
      assert.deepStrictEqual(
        plans.flatMap(plan => plan.steps.filter(step => step.startsWith('SCAN'))),
        [],
        'the files of a checkpoint are found by its id',
      )
    }).pipe(Effect.provide(database)),
  )
})
