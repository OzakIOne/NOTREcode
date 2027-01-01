import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import type { SqlClient } from 'effect/sql'
import { openStorage } from '../src/index.ts'
import { sqliteDriver } from '../src/platform-sqlite.ts'
import { pluginKvTransfer, makePluginKv } from '../src/plugin-kv.ts'
import type { PluginKvOwner } from '../src/plugin-kv-contracts.ts'

/** A fresh SQLite file for one test, opened as the layer its effect is provided with. */
const withFreshDatabase = <A, E>(use: Effect.Effect<A, E, SqlClient.SqlClient>, settings: { readonly pluginKvQuotaBytes?: number } = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped()

    const layer = yield* openStorage({ drivers: [sqliteDriver], filename: path.join(directory, 'test.db'), settings })

    return yield* use.pipe(Effect.provide(layer))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const installation: PluginKvOwner = { scope: 'installation' }

describe('the plugin key-value store', () => {
  it.live('moves selected keys and owners to a fresh home', () =>
    withFreshDatabase(
      Effect.gen(function* () {
        const one = yield* makePluginKv('one')
        const two = yield* makePluginKv('two')
        yield* one.set({ owner: installation, key: 'name', value: { nested: [true, null] } })
        yield* one.set({ owner: { scope: 'thread', id: 't' }, key: 'name', value: 42 })
        yield* two.set({ owner: installation, key: 'name', value: 'private' })
        const data = yield* (yield* pluginKvTransfer).export(['one'])
        assert.strictEqual(data.length, 2)
        yield* withFreshDatabase(
          Effect.gen(function* () {
            const target = yield* pluginKvTransfer
            yield* target.import(data, Effect.fail('refused')).pipe(Effect.flip)
            assert.deepStrictEqual(yield* target.export(), [])
            yield* target.import(data, Effect.void)
            assert.deepStrictEqual(yield* target.export(), data)
          }),
        )
      }),
    ),
  )

  it.live('previews removal and only clears the opted-in plugin', () =>
    withFreshDatabase(
      Effect.gen(function* () {
        const transfer = yield* pluginKvTransfer
        for (const id of ['one', 'two']) yield* (yield* makePluginKv(id)).set({ owner: installation, key: 'k', value: id })
        const before = yield* transfer.export()
        assert.deepStrictEqual(yield* transfer.remove({ id: 'one' }), { count: 1, deleted: false })
        assert.deepStrictEqual(yield* transfer.export(), before)
        yield* transfer.remove({ id: 'one', deleteData: true })
        assert.deepStrictEqual(
          yield* transfer.export(),
          before.filter(row => row.plugin === 'two'),
        )
      }),
    ),
  )

  it.live('counts UTF-8 bytes across owners, rolls back excess writes and frees room on delete per plugin', () =>
    withFreshDatabase(
      Effect.gen(function* () {
        const one = yield* makePluginKv('one')
        const two = yield* makePluginKv('two')
        const first = { owner: installation, key: 'é', value: 'é' } // two key bytes and four JSON bytes
        const next = { owner: { scope: 'thread' as const, id: 't' }, key: 'k', value: 1 }
        yield* one.set(first)
        yield* two.set(first)
        yield* one.set(first)
        const error = yield* Effect.flip(one.set({ ...first, value: 'é!' }))
        assert.strictEqual(error._tag, 'PluginKvQuotaExceeded')
        assert.include(error.message, 'storage.pluginKvQuotaBytes')
        assert.deepStrictEqual(yield* one.get(first), Option.some('é'))
        assert.strictEqual((yield* Effect.flip(one.set(next)))._tag, 'PluginKvQuotaExceeded')
        assert.isTrue(Option.isNone(yield* one.get(next)))
        yield* one.delete(first)
        yield* one.set(next)
        assert.deepStrictEqual(yield* one.get(next), Option.some(1))
        assert.deepStrictEqual(yield* two.get(first), Option.some('é'))
      }),
      { pluginKvQuotaBytes: 6 },
    ),
  )

  it.live('sets, reads back, and deletes a value; a key never stored reads none', () =>
    withFreshDatabase(
      Effect.gen(function* () {
        const kv = yield* makePluginKv('one')
        yield* kv.set({ owner: installation, key: 'last-choice', value: { id: 'b', tags: ['x', 1, null] } })
        assert.deepStrictEqual(yield* kv.get({ owner: installation, key: 'last-choice' }), Option.some({ id: 'b', tags: ['x', 1, null] }))
        assert.isTrue(Option.isNone(yield* kv.get({ owner: installation, key: 'never-stored' })))
        yield* kv.set({ owner: installation, key: 'last-choice', value: 'replaced' })
        assert.deepStrictEqual(yield* kv.get({ owner: installation, key: 'last-choice' }), Option.some('replaced'), 'a set replaces the value')
        yield* kv.delete({ owner: installation, key: 'last-choice' })
        assert.isTrue(Option.isNone(yield* kv.get({ owner: installation, key: 'last-choice' })), 'a delete removes the value')
      }),
    ),
  )

  it.live('a prefix scan pages with `after`, ends with no `next`, and matches `%` and `_` as plain characters', () =>
    withFreshDatabase(
      Effect.gen(function* () {
        const kv = yield* makePluginKv('one')
        for (const key of ['a/1', 'a/2', 'a/3', 'b/1']) yield* kv.set({ owner: installation, key, value: key })
        const first = yield* kv.scan({ owner: installation, prefix: 'a/', limit: 2 })
        assert.deepStrictEqual(first, {
          entries: [
            { key: 'a/1', value: 'a/1' },
            { key: 'a/2', value: 'a/2' },
          ],
          next: 'a/2',
        })
        const second = yield* kv.scan({ owner: installation, prefix: 'a/', after: first.next, limit: 2 })
        assert.deepStrictEqual(second, { entries: [{ key: 'a/3', value: 'a/3' }] }, 'the last page has no next')

        for (const key of ['a%b', 'a_b', 'axb']) yield* kv.set({ owner: installation, key, value: key })
        const percent = yield* kv.scan({ owner: installation, prefix: 'a%' })
        assert.deepStrictEqual(
          percent.entries.map(entry => entry.key),
          ['a%b'],
          '% is not a wildcard',
        )
        const underscore = yield* kv.scan({ owner: installation, prefix: 'a_' })
        assert.deepStrictEqual(
          underscore.entries.map(entry => entry.key),
          ['a_b'],
          '_ is not a wildcard',
        )
      }),
    ),
  )

  it.live('a value one plugin sets is not visible to another plugin, by get or by scan', () =>
    withFreshDatabase(
      Effect.gen(function* () {
        const one = yield* makePluginKv('one')
        const two = yield* makePluginKv('two')
        yield* one.set({ owner: installation, key: 'shared-name', value: 1 })
        assert.deepStrictEqual(yield* one.get({ owner: installation, key: 'shared-name' }), Option.some(1))
        assert.isTrue(Option.isNone(yield* two.get({ owner: installation, key: 'shared-name' })), 'plugin two cannot read plugin one')
        assert.deepStrictEqual(yield* two.scan({ owner: installation, prefix: '' }), { entries: [] }, 'nor scan it')
      }),
    ),
  )

  it.live('the same key under two threads and the installation is three values', () =>
    withFreshDatabase(
      Effect.gen(function* () {
        const kv = yield* makePluginKv('one')
        const t1: PluginKvOwner = { scope: 'thread', id: 't1' }
        const t2: PluginKvOwner = { scope: 'thread', id: 't2' }
        yield* kv.set({ owner: t1, key: 'draft', value: 'from t1' })
        yield* kv.set({ owner: t2, key: 'draft', value: 'from t2' })
        yield* kv.set({ owner: installation, key: 'draft', value: 'installation' })
        assert.deepStrictEqual(yield* kv.get({ owner: t1, key: 'draft' }), Option.some('from t1'))
        assert.deepStrictEqual(yield* kv.get({ owner: t2, key: 'draft' }), Option.some('from t2'))
        assert.deepStrictEqual(yield* kv.get({ owner: installation, key: 'draft' }), Option.some('installation'))
        assert.deepStrictEqual(yield* kv.scan({ owner: t1, prefix: '' }), { entries: [{ key: 'draft', value: 'from t1' }] })
        assert.deepStrictEqual(yield* kv.scan({ owner: { scope: 'project', id: 't1' }, prefix: '' }), { entries: [] }, 'a project id is not a thread id')
      }),
    ),
  )

  it.live('the migration runs once: a second handle in the same database opens without failing', () =>
    withFreshDatabase(
      Effect.gen(function* () {
        const first = yield* makePluginKv('one')
        yield* first.set({ owner: installation, key: 'k', value: 'kept' })
        const second = yield* makePluginKv('two')
        const again = yield* makePluginKv('one')
        assert.deepStrictEqual(yield* again.get({ owner: installation, key: 'k' }), Option.some('kept'), 'the table and its rows survive the re-open')
        assert.isTrue(Option.isNone(yield* second.get({ owner: installation, key: 'k' })))
      }),
    ),
  )
})
