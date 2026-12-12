import * as NodeServices from '@effect/platform-node/NodeServices'
import { Kernel } from '@maocode/kernel'
import { local } from '@maocode/runtime'
import { openStorage, type StorageDriver } from '@maocode/storage'
import { sqliteDriver } from '@maocode/storage-sqlite'
import { ConfigProvider, Context, Effect, FileSystem, Layer, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { libsqlDriver } from '../src/index.ts'

/**
 * The libSQL driver against the SQLite one on the same machine: a local runtime boot (every default built-in opening and
 * migrating its tables, cold on a fresh home and warm on the same home), then statement costs on one file. Run:
 * `node plugins/storage-libsql/bench/drivers.ts`.
 */
const boots = 5
const statements = 2_000

const median = (values: ReadonlyArray<number>) => values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)] ?? 0

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const start = performance.now()
    yield* effect
    return performance.now() - start
  })

const boot = (options: { readonly driver: StorageDriver; readonly home: string; readonly project: string }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invokeEncoded('threads.list', {})
  }).pipe(
    Effect.provide(
      local({ project: options.project, pluginLoad: 'off', storageDrivers: [libsqlDriver] }).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))),
      ),
    ),
  )

const bootTimes = (driver: StorageDriver, root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const project = path.join(root, 'project')
    yield* fs.makeDirectory(project, { recursive: true })
    const cold: Array<number> = []
    const warm: Array<number> = []
    for (let index = 0; index < boots; index++) {
      const home = path.join(root, `${driver.id}-home-${index}`)
      yield* fs.makeDirectory(home, { recursive: true })
      yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ storage: { driver: driver.id } }))
      cold.push(yield* timed(boot({ driver, home, project })))
      warm.push(yield* timed(boot({ driver, home, project })))
    }
    return { cold: median(cold), warm: median(warm) }
  })

const statementTimes = (driver: StorageDriver, filename: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const layer = yield* openStorage({ drivers: [sqliteDriver, libsqlDriver], settings: { driver: driver.id }, filename })
      const sql = yield* Effect.map(Layer.build(layer), context => Context.get(context, SqlClient.SqlClient))
      yield* sql`CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT NOT NULL)`
      const perStatement = (millis: number) => Math.round((millis * 1e3) / statements)
      const autocommit = yield* timed(
        Effect.forEach(Array.from({ length: statements }), (_, index) => sql`INSERT INTO items (body) VALUES (${`row ${index}`})`),
      )
      const batched = yield* timed(
        sql.withTransaction(Effect.forEach(Array.from({ length: statements }), (_, index) => sql`INSERT INTO items (body) VALUES (${`batch ${index}`})`)),
      )
      const reads = yield* timed(Effect.forEach(Array.from({ length: statements }), (_, index) => sql`SELECT body FROM items WHERE id = ${index + 1}`))
      return { autocommit: perStatement(autocommit), batched: perStatement(batched), reads: perStatement(reads) }
    }),
  )

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-libsql-bench-' })
  const rows: Array<string> = []
  // One untimed boot first, so neither driver pays the module loading of the first runtime in its numbers.
  yield* bootTimes(sqliteDriver, path.join(root, 'warmup'))
  for (const driver of [sqliteDriver, libsqlDriver]) {
    const boot = yield* bootTimes(driver, path.join(root, driver.id))
    const each = yield* statementTimes(driver, path.join(root, `${driver.id}-statements.db`))
    rows.push(`| ${driver.id} | ${boot.cold.toFixed(0)} ms | ${boot.warm.toFixed(0)} ms | ${each.autocommit} µs | ${each.batched} µs | ${each.reads} µs |`)
  }
  console.log(
    [
      `| driver | cold boot (median of ${boots}) | warm boot | autocommit insert | insert in one transaction | point select |`,
      '| --- | ---: | ---: | ---: | ---: | ---: |',
      ...rows,
    ].join('\n'),
  )
})

await Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
