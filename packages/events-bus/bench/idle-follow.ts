import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { SqlClient, Statement } from 'effect/sql'
import { type BusTransport, type EventBusShape, EventBuses, EventTopic, sqliteTransport } from '../src/index.ts'
import { type SqliteTransportOptions } from '../src/sqlite.ts'

/**
 * What the SQLite bus still costs when nobody talks to it, after the probe/backoff change (`events.notification`): the
 * newest-offset lookups a quiet follower makes, the full event reads it still makes, what one subscriber costs at
 * attach, and what a bounded burst from another process costs to deliver.
 *
 * The counters sit at the SQL boundary (`Statement.CurrentTransformer`) and at the transport one, so a probe and a full
 * read are told apart by the statement each runs: `sql.probe` counts every `SELECT MAX(offset)` (the probe loop) and
 * `SELECT seq` (the transport's own `head`), `sql.read` every `SELECT offset, topic, payload`. Nothing here changes the bus: the same
 * SQLite calls run, on a real file that two connections share.
 *
 * Run: `taskset -c 0-3 node packages/events-bus/bench/idle-follow.ts`.
 */

const Marker = Schema.Struct({ n: Schema.Number })
const markers = EventTopic.make({ name: 'bench.markers', schema: Marker })

/** One SQL statement, by what it does to the bus: what `sqliteTransport` runs, and the rest. */
export interface SqlCounters {
  /** `SELECT MAX(offset)`, the newest-offset lookup a probe asks for, and `SELECT seq`, the transport's own `head`. */
  probe: number
  /** `SELECT offset, topic, payload`: a full event read, the one that returns rows and decodes them. */
  read: number
  append: number
  /** The two `DELETE`s of a retention round. */
  prune: number
  /** Migration statements, run once when a connection opens. */
  schema: number
  other: number
}

/** Which counter a statement moves, from its text. Shared by the bench and the test that proves the counters. */
const kindOf = (text: string): keyof SqlCounters => {
  const statement = text.replace(/\s+/g, ' ').trim().toUpperCase()
  if (statement.startsWith('SELECT MAX(OFFSET)') || statement.startsWith('SELECT SEQ AS HEAD')) return 'probe'
  if (statement.startsWith('SELECT OFFSET, TOPIC, PAYLOAD')) return 'read'
  if (statement.startsWith('INSERT INTO BUS_EVENTS')) return 'append'
  if (statement.startsWith('DELETE FROM BUS_EVENTS')) return 'prune'
  if (statement.startsWith('CREATE TABLE') || statement.startsWith('PRAGMA')) return 'schema'
  return 'other'
}

/**
 * The `CurrentTransformer` that counts what the transport runs, the hook `effect/sql` runs before a statement executes.
 * It returns the statement unchanged: the SQLite call is the real one.
 */
const countStatements =
  (counters: SqlCounters): Statement.Transformer =>
  (self: Statement.Statement<unknown>) =>
    Effect.sync(() => {
      counters[kindOf(self.compile()[0])] += 1
      return self
    })

/** One `readAfter` the follower made: where it started, and which offsets came back. */
interface ReadWindow {
  readonly after: number
  readonly limit: number
  readonly offsets: ReadonlyArray<number>
}

/** Transport calls, kept apart from the SQL counters so a probe loop is not confused with a `head` read. */
interface TransportCalls {
  head: number
  read: number
  append: number
  wait: number
}

/** A transport with its calls recorded, and the counters of the statements it ran. */
export interface Watch {
  readonly transport: BusTransport
  readonly sql: SqlCounters
  readonly windows: Array<ReadWindow>
  readonly calls: TransportCalls
  readonly rowsRead: number
}

/**
 * The counter harness this bench and its test share: the SQL counters, the transport calls and the two audits that make
 * a number believable. One namespace, because they are one seam — a statement classification and the read windows it
 * explains mean nothing apart.
 */
export class BusWatch {
  static emptyCounters = (): SqlCounters => ({ probe: 0, read: 0, append: 0, prune: 0, schema: 0, other: 0 })

  /** Which counter a statement moves, from its text. */
  static statementKind = (text: string): keyof SqlCounters => kindOf(text)

  /**
   * Runs `body` with the SQL counter in scope. `CurrentTransformer` is a reference read from the running fiber, so it
   * has to wrap the reader as well as the transport: a subscriber's replay reads from the subscriber's own fiber.
   */
  static counted = <A, E, R>(counters: SqlCounters, body: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    body.pipe(Effect.provideService(Statement.CurrentTransformer, countStatements(counters)))

  /** The transport one bus reads through, every call and every read window recorded. The SQLite calls are its own. */
  static of = (transport: BusTransport, sql: SqlCounters = BusWatch.emptyCounters()): Watch => {
    const windows: Array<ReadWindow> = []
    const calls: TransportCalls = { head: 0, read: 0, append: 0, wait: 0 }
    /** Rows the follower read, kept behind a getter so the watch reads the running count, not the one it started with. */
    let rowsRead = 0
    const watched: BusTransport = {
      name: transport.name,
      onDisk: transport.onDisk,
      head: Effect.tap(transport.head, () => Effect.sync(() => (calls.head += 1))),
      append: records => Effect.tap(transport.append(records), () => Effect.sync(() => (calls.append += 1))),
      readAfter: (after, limit) =>
        Effect.tap(transport.readAfter(after, limit), records =>
          Effect.sync(() => {
            calls.read += 1
            rowsRead += records.length
            windows.push({ after, limit, offsets: records.map(record => record.offset) })
          }),
        ),
      wait: after => Effect.tap(transport.wait(after), () => Effect.sync(() => (calls.wait += 1))),
      prune: transport.prune,
    }
    return {
      transport: watched,
      sql,
      windows,
      calls,
      get rowsRead() {
        return rowsRead
      },
    }
  }

  /**
   * The newest-offset lookups the probe loop made: every counted lookup less the `head` reads the transport made.
   * A probe reads no row and decodes nothing; a full read is what `sql.read` counts.
   */
  static probes = (watch: Watch) => watch.sql.probe - watch.calls.head

  /** A read that returned the rows a previous read from the same offset already returned: the record ingested twice. */
  static duplicatedReads = (watch: Watch): ReadonlyArray<string> => {
    const seen = new Set<string>()
    const problems: Array<string> = []
    for (const window of watch.windows) {
      if (window.offsets.length === 0) continue
      const key = `${window.after}:${window.offsets.join(',')}`
      if (seen.has(key)) problems.push(`duplicated read: reads after offset ${window.after} both returned offsets ${window.offsets.join(',')}`)
      else seen.add(key)
    }
    return problems
  }

  /**
   * What a subscriber saw against what was committed: every marker once, in append order. A short, repeated or
   * reordered observation is named, so a counter that is wrong fails instead of passing quietly.
   */
  static compareObserved = (observed: ReadonlyArray<number>, expected: ReadonlyArray<number>): ReadonlyArray<string> => {
    const problems: Array<string> = []
    if (observed.length !== expected.length) problems.push(`observed ${observed.length} markers, expected ${expected.length}: ${observed.join(',')}`)
    const repeated = observed.filter((marker, index) => observed.indexOf(marker) !== index)
    if (repeated.length > 0) problems.push(`observed twice: ${repeated.join(',')}`)
    if (observed.some((marker, index) => expected[index] !== marker))
      problems.push(`out of order: saw ${observed.join(',')} where ${expected.join(',')} was committed`)
    const missing = expected.filter(marker => !observed.includes(marker))
    if (missing.length > 0) problems.push(`never observed: ${missing.join(',')}`)
    return problems
  }

  /**
   * One connection to `filename`: its counted transport, and a bus whose follower reads through the watch. Two calls on
   * one filename model two processes, as `packages/events-bus/bench/publish.ts` does. Calls are counted on `watch`; wrap
   * the workload in `counted` for the statements a subscriber's own replay runs.
   */
  static open = (filename: string, options: SqliteTransportOptions = {}, counters: SqlCounters = BusWatch.emptyCounters()) =>
    Effect.gen(function* () {
      const context = yield* Layer.build(SqlitePlatform.node({ filename }))
      const sql = yield* Effect.service(SqlClient.SqlClient).pipe(Effect.provideContext(context))
      const transport = yield* sqliteTransport(options).pipe(Effect.provideContext(context))
      const watch = BusWatch.of(transport, counters)
      const bus = yield* EventBuses.overTransport({ transport: watch.transport })

      return { sql, watch, bus }
    })
}

const busFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-events-bus-idle-' }), 'bus.db')
})

interface Opened {
  /** A connection to the same file, for the statements a second process would run. */
  readonly sql: SqlClient.SqlClient
  readonly watch: Watch
  readonly bus: EventBusShape
}

/** One subscriber that drains its topic: at idle it parks on its log's signal and costs nothing until an event lands. */
const drain = (bus: EventBusShape) => Effect.flatMap(bus.subscribe(markers), Stream.runDrain).pipe(Effect.forkScoped)

const counts = (watch: Watch) => ({
  probes: BusWatch.probes(watch),
  reads: watch.sql.read,
  rowsRead: watch.rowsRead,
  waits: watch.calls.wait,
  heads: watch.calls.head,
  appends: watch.sql.append,
})

const between = (before: ReturnType<typeof counts>, after: ReturnType<typeof counts>) => ({
  probes: after.probes - before.probes,
  reads: after.reads - before.reads,
  rowsRead: after.rowsRead - before.rowsRead,
  waits: after.waits - before.waits,
  heads: after.heads - before.heads,
  appends: after.appends - before.appends,
})

/** `rows` markers appended the way another process's publish does: one committed `INSERT` each. */
const seed = (opened: Opened, rows: number) =>
  Effect.forEach(
    Array.from({ length: rows }, (_, index) => index + 1),
    n => opened.watch.transport.append([{ topic: markers.name, payload: JSON.stringify({ n }) }]),
    { discard: true },
  )

/**
 * One follower on its own file while nobody publishes. `subscribers` subscriptions are open and draining: a runtime
 * with its core watches attached, which is not the same as a bus nobody subscribed to.
 */
const idle = (label: string, options: SqliteTransportOptions, subscribers: number, rows: number, windowMs: number) =>
  Effect.gen(function* () {
    const counters = BusWatch.emptyCounters()
    const filename = yield* busFile
    return yield* BusWatch.counted(
      counters,
      Effect.gen(function* () {
        const opened = yield* BusWatch.open(filename, options, counters)
        if (rows > 0) yield* seed(opened, rows)
        // Drain a topic nobody here publishes on, so the seeded rows are not a subscriber's business.
        yield* Effect.forEach(
          Array.from({ length: subscribers }, () => opened.bus),
          drain,
          { discard: true },
        )
        // Let the follower settle into its wait: its first read, then the probe loop.
        yield* Effect.sleep('500 millis')
        const before = counts(opened.watch)
        const cpuBefore = process.cpuUsage()
        const started = performance.now()
        yield* Effect.sleep(`${windowMs} millis`)

        const elapsed = performance.now() - started
        const cpu = process.cpuUsage(cpuBefore)
        const moved = between(before, counts(opened.watch))
        const perSecond = (count: number) => Math.round((count / elapsed) * 1_000 * 10) / 10
        return {
          scenario: label,
          windowMs: Math.round(elapsed),
          'probes/s': perSecond(moved.probes),
          'full reads/s': perSecond(moved.reads),
          'rows read/s': perSecond(moved.rowsRead),
          'CPU µs/s': Math.round((cpu.user + cpu.system) / (elapsed / 1_000)),
          'probes in window': moved.probes,
          'full reads in window': moved.reads,
          'watches parked': subscribers,
        }
      }),
    )
  }).pipe(Effect.scoped)

/** What one subscriber costs at attach: at the head (`after` unset), and replaying the table (`after: 0`). */
const attach = (label: string, rows: number, resume: boolean) =>
  Effect.gen(function* () {
    const counters = BusWatch.emptyCounters()
    const filename = yield* busFile
    return yield* BusWatch.counted(
      counters,
      Effect.gen(function* () {
        const writer = yield* BusWatch.open(filename, { notification: 'poll', pollIntervalMs: 100 })
        yield* seed(writer, rows)
        const reader = yield* BusWatch.open(filename, {}, counters)
        const before = counts(reader.watch)
        const started = performance.now()
        const subscription = yield* reader.bus.subscribe(markers, resume ? { after: 0 } : undefined)
        /** At the head there is nothing to replay: the attach is one `head` read, so only the resume case drains rows. */
        const seen = resume ? yield* Stream.runCollect(Stream.take(subscription, rows)) : []

        const elapsed = performance.now() - started
        const moved = between(before, counts(reader.watch))
        return {
          scenario: label,
          rows,
          'rows delivered': seen.length,
          'full reads': moved.reads,
          'rows read': moved.rowsRead,
          probes: moved.probes,
          'attach ms': Math.round(elapsed * 10) / 10,
          problems: BusWatch.compareObserved(
            seen.map(delivery => (delivery._tag === 'Event' ? delivery.value.n : Number.NaN)),
            resume ? Array.from({ length: rows }, (_, index) => index + 1) : [],
          ),
          duplicatedReads: BusWatch.duplicatedReads(reader.watch),
        }
      }),
    )
  }).pipe(Effect.scoped)

/** A bounded burst another process appends while this one watches: every marker once, in order, and what it read. */
const burst = (label: string, rows: number) =>
  Effect.gen(function* () {
    const counters = BusWatch.emptyCounters()
    const filename = yield* busFile
    return yield* BusWatch.counted(
      counters,
      Effect.gen(function* () {
        const writer = yield* BusWatch.open(filename)
        const reader = yield* BusWatch.open(filename, {}, counters)
        const before = counts(reader.watch)
        const started = performance.now()
        const subscription = yield* reader.bus.subscribe(markers)
        const collect = Stream.runCollect(Stream.take(subscription, rows)).pipe(
          Effect.map(deliveries => deliveries.map(delivery => (delivery._tag === 'Event' ? delivery.value.n : Number.NaN))),
        )
        const [seen] = yield* Effect.all([collect, seed(writer, rows)], { concurrency: 'unbounded' })

        const elapsed = performance.now() - started
        const moved = between(before, counts(reader.watch))
        return {
          scenario: label,
          markers: rows,
          'markers observed': seen.length,
          'full reads': moved.reads,
          'rows read': moved.rowsRead,
          probes: moved.probes,
          'rows per read': moved.reads === 0 ? 0 : Math.round(moved.rowsRead / moved.reads),
          'burst ms': Math.round(elapsed * 10) / 10,
          problems: BusWatch.compareObserved(
            seen,
            Array.from({ length: rows }, (_, index) => index + 1),
          ),
          duplicatedReads: BusWatch.duplicatedReads(reader.watch),
        }
      }),
    )
  }).pipe(Effect.scoped)

if (import.meta.main) {
  const program = Effect.gen(function* () {
    const idleRuns = [
      yield* idle('probe (default), no subscriber, empty table', {}, 0, 0, 2_000),
      yield* idle('probe (default), two subscribers, empty table', {}, 2, 0, 2_000),
      yield* idle('probe (default), no subscriber, 10 000 rows', {}, 0, 10_000, 2_000),
      yield* idle('poll 100 ms (the path before the probe), no subscriber, 10 000 rows', { notification: 'poll', pollIntervalMs: 100 }, 0, 10_000, 2_000),
    ]
    const attachRuns = [yield* attach('attach at the head, 10 000 rows', 10_000, false), yield* attach('attach replaying the table, 10 000 rows', 10_000, true)]
    const burstRuns = [yield* burst('another connection appends 500 markers', 500)]

    return { idle: idleRuns, attach: attachRuns, burst: burstRuns }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  console.log(JSON.stringify(await Effect.runPromise(program), null, 2))
}
