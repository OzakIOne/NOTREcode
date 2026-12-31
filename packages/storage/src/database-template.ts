import { SqliteClient } from '@effect/sql-sqlite-node'
import { Cause, Effect, Exit, FileSystem, Layer, Option, Path, Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import type { FreshDatabaseRequest } from './fresh-database.ts'
import { type MakeAtOnce, madeAtOnce, type Migrated, migrate, type Recording, recordMigrations, startedFromCopy } from './index.ts'
import { makeTables } from './migrated-tables.ts'

/** The migrations one boot of a plugin set ran, then the database file they make. */
type Template =
  | { readonly _tag: 'Recording' }
  | { readonly _tag: 'Recorded'; readonly recording: Recording }
  | { readonly _tag: 'Ready'; readonly bytes: Uint8Array; readonly calls: ReadonlyArray<Migrated> }
  | { readonly _tag: 'Refused'; readonly why: Error }

/**
 * By plugin set. In memory, so nothing outlives the process that built it: a copy never meets another checkout's
 * migrations or another SQLite version, and two test processes never build the same file.
 */
const templates = new Map<string, Template>()

/** What a boot fails with when its set's recorded migrations do not make the same database again. */
const cannotReplay = (plugin: string, what: string) =>
  new Error(
    `No test home can start from a migrated copy: the migrations of ${plugin}, run again on an empty database, ${what}. Declare them once at module level, take the SqlClient inside each step and read nothing a boot wrote, or add the test file to \`migratesItself\` in tooling/vitest/database-template.ts.`,
  )

/** The recorded row counts of the calls that finished: a boot that was stopped may have left one halfway. */
const finished = (recorded: Recording) => {
  const steps = new Set(recorded.calls.flatMap(call => call.migrations.map(step => `${call.plugin} ${step.id}`)))

  return recorded.changes.filter(change => steps.has(change.slice(0, change.lastIndexOf(' '))))
}

/**
 * Runs the recorded migrations on the empty database in context. A step that fails there, or changes another number of
 * rows than it did in the recorded boot (it read something the boot itself had written), is a fault to repair: falling
 * back to migrating every home cost each start of most plugin sets 110 ms, and nothing said so (2026-12-31).
 */
const replay = Effect.fn('database template replay')(function* (recorded: Recording) {
  const sql = yield* SqlClient.SqlClient
  const replayed = recordMigrations(sql)
  madeAtOnce(sql, makeTables)
  yield* Effect.forEach(
    recorded.calls,
    call => Effect.catchCause(migrate(call), cause => Effect.fail(cannotReplay(call.plugin, `fail (${String(Cause.squash(cause))})`))),
    { discard: true },
  )
  const was = finished(recorded).toSorted()
  // Sorted: plugins that migrate side by side finish their steps in any order.
  const again = replayed.changes.toSorted()
  const other = was.find((change, at) => change !== again[at]) ?? again[was.length]
  if (other !== undefined) return yield* Effect.fail(cannotReplay(other.slice(0, other.indexOf(' ')), `change other rows than in the first boot (${other})`))
})

/** The bytes of a file the recorded migrations made, read once it is closed: schema, ledger and what they insert. */
const build = Effect.fn('database template build')(function* (request: FreshDatabaseRequest, recorded: Recording) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-database-template-' }), 'template.sqlite')
  yield* replay(recorded).pipe(Effect.provide(request.open(file)))

  return yield* fs.readFile(file)
}, Effect.scoped)

/** Whether one of `ids` migrates under this ledger: its id, or a ledger named after it (`<id>-<part>`). */
const owns = (ids: ReadonlyArray<string>, ledger: string) => ids.some(id => ledger === id || ledger.startsWith(`${id}-`))

/** `makeTables` for the plugins a copy holds: the others' steps may count their runs or change between two homes. */
const makeKept =
  (others: ReadonlyArray<string>): MakeAtOnce =>
  options =>
    owns(others, options.plugin) ? Effect.succeed(false) : makeTables(options)

/** The part of a recorded boot whose ledgers `kept` accepts. */
const only = (recording: Recording, kept: (ledger: string) => boolean): Recording => ({
  calls: recording.calls.filter(call => kept(call.plugin)),
  changes: recording.changes.filter(change => kept(change.slice(0, change.indexOf(' ')))),
})

/** The same for two sets that differ only in `others`. */
const keyOf = (plugins: ReadonlyArray<string>, others: ReadonlyArray<string>) =>
  plugins
    .filter(id => !others.includes(id))
    .toSorted()
    .join(' ')

/** Keeps why no copy of this set can be made, so each later boot of it fails the same way. */
const refusing =
  (kept: Map<string, Template> | Map<string, OpenTemplate>, key: string) =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<never> => {
    const found = Cause.squash(cause)
    const why = found instanceof Error ? found : new Error(String(found))
    kept.set(key, { _tag: 'Refused', why })

    return Effect.die(why)
  }

const watch = (input: { readonly key: string; readonly others: ReadonlyArray<string>; readonly layer: Layer.Layer<SqlClient.SqlClient, unknown> }) =>
  Layer.tap(input.layer, context =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provideContext(context))
      const recording = recordMigrations(sql)
      madeAtOnce(sql, makeKept(input.others))
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => templates.set(input.key, { _tag: 'Recorded', recording: only(recording, ledger => !owns(input.others, ledger)) })),
      )
    }),
  )

/** Puts the copy in place and opens it; `migrate` then refuses a plugin whose migrations are not the ones that made it. */
const openCopy = Effect.fn('database template copy')(function* (request: FreshDatabaseRequest, copy: Extract<Template, { readonly _tag: 'Ready' }>) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.writeFile(request.filename, copy.bytes)

  return Layer.tap(request.open(request.filename), context =>
    Effect.map(SqlClient.SqlClient.pipe(Effect.provideContext(context)), sql => startedFromCopy(sql, copy.calls)),
  )
})

/**
 * Opens a home's database for a test run. The first boot of a plugin set migrates its empty database as an installation
 * does, and its migrations are recorded; from the second boot on, a home with no database yet starts from a copy of one
 * those same migrations made, so its boot finds nothing to apply. A home that already has a database is opened as is.
 *
 * The copy holds what the migrations write and nothing a boot writes afterwards: two homes never share an installation
 * id, a secret or a row. A plugin set whose recorded migrations cannot be replayed fails its next boots, naming the plugin.
 *
 * `others` names the plugins of the set the copy leaves out: sets that differ only in those share it, and each of them
 * applies its own migrations on top.
 */
export const openFromTemplate = (request: FreshDatabaseRequest, others: ReadonlyArray<string> = []) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      // An in-memory database (`:memory:`) has no file to start from.
      if (request.filename.startsWith(':') || (yield* fs.exists(request.filename))) return request.open(request.filename)
      const key = keyOf(request.plugins, others)
      const template = templates.get(key)
      if (template === undefined) {
        templates.set(key, { _tag: 'Recording' })

        return watch({ key, others, layer: request.open(request.filename) })
      }
      if (template._tag === 'Recording') return request.open(request.filename)
      if (template._tag === 'Refused') return yield* Effect.die(template.why)
      if (template._tag === 'Ready') return yield* openCopy(request, template)
      templates.set(key, { _tag: 'Recording' })
      const bytes = yield* build(request, template.recording).pipe(Effect.catchCause(refusing(templates, key)))
      const made = { _tag: 'Ready', bytes, calls: template.recording.calls } as const
      templates.set(key, made)

      return yield* openCopy(request, made)
    }),
  )

/** As `Template`, for a database that is already open: the migrated one stays open in memory, to be copied from. */
type OpenTemplate =
  | { readonly _tag: 'Recording' }
  | { readonly _tag: 'Recorded'; readonly recording: Recording }
  | { readonly _tag: 'Ready'; readonly source: SqliteClient.SqliteClient; readonly calls: ReadonlyArray<Migrated> }
  | { readonly _tag: 'Refused'; readonly why: Error }

/** By plugin set, in memory for the same reasons as `templates`. */
const openTemplates = new Map<string, OpenTemplate>()

/** Migrates an in-memory database that lives as long as the process: every later home of the set is copied from it. */
const buildOpen = Effect.fn('database template build open')(function* (recorded: Recording) {
  const context = yield* Layer.buildWithScope(SqliteClient.layer({ filename: ':memory:' }), yield* Scope.make())
  yield* replay(recorded).pipe(Effect.provideContext(context))

  return yield* SqliteClient.SqliteClient.pipe(Effect.provideContext(context))
})

/** Fills the empty database behind `sql`, or answers how to keep what the boot that comes now migrates. */
const fill = Effect.fn('database template fill')(function* (sql: SqlClient.SqlClient, key: string, others: ReadonlyArray<string>) {
  const file = (yield* sql<{ readonly name: string; readonly file: string }>`PRAGMA database_list`).find(row => row.name === 'main')?.file ?? ''
  if (file === '' || (yield* sql`SELECT 1 FROM sqlite_master LIMIT 1`).length > 0) return Option.none()
  const template = openTemplates.get(key)
  if (template === undefined) {
    openTemplates.set(key, { _tag: 'Recording' })
    const recording = recordMigrations(sql)
    madeAtOnce(sql, makeKept(others))

    return Option.some((booted: boolean) => {
      if (booted) openTemplates.set(key, { _tag: 'Recorded', recording: only(recording, ledger => !owns(others, ledger)) })
      else openTemplates.delete(key)
    })
  }
  if (template._tag === 'Recording') return Option.none()
  if (template._tag === 'Refused') return yield* Effect.die(template.why)
  let ready = template
  if (ready._tag === 'Recorded') {
    openTemplates.set(key, { _tag: 'Recording' })
    const { recording } = ready
    const source = yield* buildOpen(recording).pipe(Effect.catchCause(refusing(openTemplates, key)))
    ready = { _tag: 'Ready', source, calls: recording.calls }
    openTemplates.set(key, ready)
  }
  yield* ready.source.backup(file)
  startedFromCopy(sql, ready.calls)

  return Option.none()
})

/**
 * The same start for a kernel a test builds itself, on a database it opened: before `boot` runs, the migrated database is
 * copied into the open, still empty file through SQLite's own backup. A database that already holds a table and an
 * in-memory one are left alone.
 *
 * The copy holds what a boot migrates and nothing later: a plugin that makes its tables on first use still makes them
 * then, so a test can see that a kernel which never used it has none.
 */
export const bootFromTemplate = <A, E, R>(input: {
  readonly sql: SqlClient.SqlClient
  readonly plugins: ReadonlyArray<string>
  readonly others?: ReadonlyArray<string>
  readonly boot: Effect.Effect<A, E, R>
}): Effect.Effect<A, E, R> => {
  const others = input.others ?? []

  return Effect.flatMap(Effect.orDie(fill(input.sql, keyOf(input.plugins, others), others)), keep =>
    Option.isNone(keep) ? input.boot : Effect.onExit(input.boot, exit => Effect.sync(() => keep.value(Exit.isSuccess(exit)))),
  )
}
