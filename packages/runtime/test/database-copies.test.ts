import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, beforeAll, describe, it } from '@effect/vitest'
import { definePlugin } from '@notrecode/kernel/plugin'
import { madeAtOnce, migrate, type Recording, recordMigrations } from '@notrecode/storage'
import { freshDatabase, type FreshDatabaseRequest } from '@notrecode/storage/fresh-database'
import { makeTables } from '@notrecode/storage/migrated-tables'
import { sqliteDriver } from '@notrecode/storage/platform-sqlite'
import { Array, ConfigProvider, Effect, Exit, FileSystem, Layer, Option } from 'effect'
import { SqlClient } from 'effect/sql'
import { local } from '../src/index.ts'

/** What a boot asks for when it reaches its database. The boot stops there: only the plugin set is wanted. */
const requestOf = Effect.fn('request of')(function* (options: Parameters<typeof local>[0]) {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-database-copies-' })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
  const asked: globalThis.Array<FreshDatabaseRequest> = []
  const { open } = freshDatabase
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      freshDatabase.open = request => {
        asked.push(request)

        return Layer.unwrap(Effect.die(new Error('the plugin set is known')))
      }
    }),
    () => Effect.sync(() => (freshDatabase.open = open)),
  )
  const boot = yield* Effect.exit(Layer.build(local({ project: null, pluginLoad: 'off', ...options }).pipe(Layer.provide(environment))))
  assert.isTrue(Exit.isFailure(boot))
  assert.lengthOf(asked, 1)

  return Option.getOrThrow(Array.head(asked))
}, Effect.scoped)

/** Every migration one start of the whole set runs, in the order they finished. */
const migrationsOf = Effect.fn('migrations of')(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-database-copies-' })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
  const recordings: globalThis.Array<Recording> = []
  const { open } = freshDatabase
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      freshDatabase.open = request =>
        Layer.tap(request.open(request.filename), context =>
          Effect.map(SqlClient.SqlClient.pipe(Effect.provideContext(context)), sql => {
            recordings.push(recordMigrations(sql))
          }),
        )
    }),
    () => Effect.sync(() => (freshDatabase.open = open)),
  )
  yield* Effect.scoped(Layer.build(local({ project: null, pluginLoad: 'off' }).pipe(Layer.provide(environment))))

  return recordings.flatMap(({ calls }) => calls)
}, Effect.scoped)

/** Everything a database holds after these migrations: each object's text, each table's rows, the steps on record. */
const after = (calls: Recording['calls'], atOnce: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    if (atOnce) madeAtOnce(sql, makeTables)
    yield* Effect.forEach(calls, migrate, { discard: true })
    const objects = yield* sql<{ readonly type: string; readonly name: string; readonly sql: string }>`
      SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name`
    const steps = yield* sql`SELECT plugin, id FROM _migrations ORDER BY plugin, id`
    const rows = yield* Effect.forEach(
      objects.filter(object => object.type === 'table' && object.name !== '_migrations'),
      object => Effect.map(sql`SELECT * FROM ${sql(object.name)}`, found => ({ table: object.name, rows: found })),
    )

    return { objects, steps, rows: rows.filter(each => each.rows.length > 0) }
  }).pipe(Effect.provide(sqliteDriver.open({ filename: ':memory:' })))

/** The plugins of a set the runtime does not name as its own. */
const undistributed = ({ plugins, distributed }: FreshDatabaseRequest) => plugins.filter(id => distributed?.includes(id) !== true).toSorted()

/**
 * The first boot of a process loads the code of every plugin: up to 26 s on a fleet host with one thread (2026-12-31),
 * and about half a second for the next one. It is paid here, under a limit of its own; every test keeps its 10 s.
 */
let calls: Recording['calls'] = []
beforeAll(async () => {
  calls = await Effect.runPromise(Effect.provide(migrationsOf(), NodeServices.layer))
}, 60_000)

/**
 * The test setup shares a migrated copy that holds the migrations of the plugins it knows (`testPlugins`,
 * `tooling/composition/test/database-copy-plugins.test.ts`): those named here, and those of a `plugins/<id>` folder.
 */
describe('the plugin set a boot opens its database with', () => {
  it.live('names every plugin the runtime brought, and leaves out a plugin of the test', () =>
    Effect.gen(function* () {
      // One boot tells both: a plugin of the default set the runtime does not name would stand beside the probe.
      const probed = yield* requestOf({ plugins: [definePlugin({ id: 'probe', version: '1.0.0', setup: Effect.succeed([]) })] })
      assert.isAbove(probed.plugins.length, 50, 'the default set')
      assert.deepStrictEqual(undistributed(probed), ['probe'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  // A test home gets the tables its plugins' migrations end with (`migrated-tables.ts`); an installation runs each step.
  it.live('makes the same database at once as step by step', () =>
    Effect.gen(function* () {
      assert.isAbove(calls.length, 40, 'the default set')
      const [steps, once] = [yield* after(calls, false), yield* after(calls, true)]
      assert.deepStrictEqual(once.objects, steps.objects)
      assert.deepStrictEqual(once.steps, steps.steps)
      assert.deepStrictEqual(once.rows, steps.rows)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
