import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, Schema, Stream, Tracer } from 'effect'
import { TestClock } from 'effect/testing'
import { SqlClient } from 'effect/sql'
import {
  type BusTransport,
  type Delivery,
  EventBus,
  type EventBusShape,
  EventBuses,
  EventTopic,
  layerSqlite,
  memoryTransport,
  sqliteTransport,
} from '../src/index.ts'
import { BusTransportFailure } from '../src/bus.ts'

const Tick = Schema.Struct({ n: Schema.Number })
const ticks = EventTopic.make({ name: 'test.ticks', schema: Tick })
const other = EventTopic.make({ name: 'test.other', schema: Tick })
const unstored = EventTopic.make({ name: 'test.unstored', schema: Tick, onDisk: false })

const values = (deliveries: ReadonlyArray<Delivery<{ readonly n: number }>>) =>
  deliveries.map(delivery => (delivery._tag === 'Event' ? delivery.value.n : `lagged ${delivery.missedFrom}..${delivery.resumeCursor}`))

const temporaryFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'bus.db')
}).pipe(Effect.provide(NodeServices.layer))

/**
 * A bus over its own connection to `filename`, as another process opens it. `follow: false` parks its follower after
 * its first read; `parked` returns once it did, so only a publish's own ingest can deliver after that.
 */
const sqliteBus = (options: { readonly filename: string; readonly follow: boolean }) =>
  Effect.gen(function* () {
    const transport = yield* sqliteTransport({ pollIntervalMs: 5 }).pipe(
      Effect.provide(yield* Layer.build(SqlitePlatform.node({ filename: options.filename }))),
    )
    const parked = yield* Deferred.make<void>()
    const parking: BusTransport = { ...transport, wait: () => Effect.andThen(Deferred.succeed(parked, undefined), Effect.never) }
    const bus = yield* EventBuses.overTransport({ transport: options.follow ? transport : parking })
    if (!options.follow) yield* Deferred.await(parked)

    return bus
  })

/**
 * A bus over its own connection whose follower is held between its first read and its wait until `release`: what
 * happens on this bus meanwhile happens before the follower looks at the table again. `failNextRead` fails one read.
 */
const heldBus = (filename: string) =>
  Effect.gen(function* () {
    const transport = yield* sqliteTransport().pipe(Effect.provide(yield* Layer.build(SqlitePlatform.node({ filename }))))
    const held = yield* Deferred.make<void>()
    const gate = yield* Deferred.make<void>()
    let failing = false
    const bus = yield* EventBuses.overTransport({
      transport: {
        ...transport,
        readAfter: (offset, limit) =>
          Effect.suspend(() => {
            if (!failing) return transport.readAfter(offset, limit)
            failing = false
            return Effect.fail(new BusTransportFailure({ message: 'the read failed', hint: 'The next read works.' }))
          }),
        wait: after => Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(gate)), Effect.andThen(transport.wait(after))),
      },
    })
    yield* Deferred.await(held)

    return {
      bus,
      release: Deferred.succeed(gate, undefined),
      failNextRead: Effect.sync(() => {
        failing = true
      }),
    }
  })

const offsets = (deliveries: ReadonlyArray<Delivery<{ readonly n: number }>>) =>
  deliveries.map(delivery => (delivery._tag === 'Event' ? [delivery.offset, delivery.value.n] : ['lagged', delivery.missedFrom]))

const restarted = (resumeCursor: number) => ({ _tag: 'Lagged' as const, missedFrom: 1, resumeCursor, restarted: true as const })

const isLast = (n: number) => (delivery: Delivery<{ readonly n: number }>) => delivery._tag === 'Event' && delivery.value.n === n

const AgentEvent = Schema.Struct({ kind: Schema.String, text: Schema.optional(Schema.String) })
const agentEvents = EventTopic.make({ name: 'test.agent', schema: AgentEvent })

/**
 * What a terminal would print for a scripted turn: the runner writes a status line after some events, the printer
 * prints each event when it pulls it. The printer pulls right after each publish, so an event that is not in the local
 * log yet would hang the pull (and the test) instead of printing.
 */
const turnTrace = (bus: EventBusShape) =>
  Effect.gen(function* () {
    const pull = yield* Stream.toPull(yield* bus.subscribe(agentEvents))
    const trace: Array<string> = []
    const script: ReadonlyArray<readonly [typeof AgentEvent.Type, string | undefined]> = [
      [{ kind: 'StepStarted' }, 'step 1 started'],
      [{ kind: 'TextDelta', text: 'Hel' }, undefined],
      [{ kind: 'TextDelta', text: 'lo' }, undefined],
      [{ kind: 'ApprovalNeeded', text: 'shell' }, 'waiting for approval'],
      [{ kind: 'StepFinished' }, undefined],
      [{ kind: 'TurnFinished' }, 'turn finished'],
    ]
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- a turn is sequential by definition
    for (const [event, status] of script) {
      yield* bus.publish(agentEvents, event)
      for (const delivery of yield* pull)
        trace.push(delivery._tag === 'Event' ? ['event', delivery.value.kind, delivery.value.text].filter(Boolean).join(' ') : 'lagged')
      if (status !== undefined) trace.push(`status ${status}`)
    }

    return trace
  })

/** A tracer that notes the text of every statement run under it. */
const recordStatements = Effect.sync(() => {
  const statements: Array<string> = []
  const tracer = Tracer.make({
    span: span => {
      const native = new Tracer.NativeSpan(span)
      const attribute = native.attribute.bind(native)
      native.attribute = (key, value) => {
        if (key === 'db.query.text' && typeof value === 'string') statements.push(value)
        attribute(key, value)
      }
      return native
    },
  })

  return { statements, tracer }
})

describe('events-bus', () => {
  it.effect('in process: a subscriber sees what was published after it subscribed, in order, per topic', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess()
      yield* bus.publish(ticks, { n: 0 })
      const stream = yield* bus.subscribe(ticks)
      yield* Effect.forEach([1, 2, 3], n => bus.publish(ticks, { n }))
      yield* bus.publish(other, { n: 99 })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(stream, 3))), [1, 2, 3])
    }).pipe(Effect.scoped),
  )

  it.effect('a slow subscriber holds no queue: past the capacity it gets one Lagged, then the retained events', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess({ capacity: 4 })
      const slow = yield* bus.subscribe(ticks)
      yield* Effect.forEach([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], n => bus.publish(ticks, { n }), { discard: true })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(slow, 5))), ['lagged 1..6', 7, 8, 9, 10])
    }).pipe(Effect.scoped),
  )

  it.effect('a subscriber that keeps up never lags, however many events pass through', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess({ capacity: 2 })
      const stream = yield* bus.subscribe(ticks)
      const pull = yield* Stream.toPull(stream)
      const seen: Array<string | number> = []
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- publish one, read one is the point
      for (let n = 1; n <= 20; n++) {
        yield* bus.publish(ticks, { n })
        seen.push(...values(yield* pull))
      }
      assert.deepStrictEqual(
        seen,
        Array.from({ length: 20 }, (_, index) => index + 1),
      )
    }).pipe(Effect.scoped),
  )

  it.live('a subscriber that is not pulling never keeps a waiting one from waking (multiplayer M76)', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess()
      // A drafts watcher busy with its own catch-up, and one waiting for the next edit, as two composers on one draft.
      yield* bus.subscribe(ticks)
      const waiting = yield* Stream.toPull(yield* bus.subscribe(ticks))
      yield* bus.publish(ticks, { n: 1 })
      assert.deepStrictEqual(values(yield* waiting), [1])
      const next = yield* Effect.forkChild(waiting)
      // The forked pull runs to its wait before the next publish.
      yield* Effect.yieldNow
      yield* Effect.yieldNow
      yield* bus.publish(ticks, { n: 2 })
      const woke = yield* Fiber.join(next).pipe(Effect.timeoutOption('1 second'))
      assert.deepStrictEqual(Option.map(woke, values), Option.some([2]), 'the waiting subscriber wakes on the second event')
    }).pipe(Effect.scoped),
  )

  it.live('over a shared transport, two buses see each other’s events and their own, in one order', () =>
    Effect.gen(function* () {
      const shared = yield* memoryTransport()
      const left = yield* EventBuses.overTransport({ transport: yield* shared.forBus })
      const right = yield* EventBuses.overTransport({ transport: yield* shared.forBus })
      const onLeft = yield* left.subscribe(ticks)
      const onRight = yield* right.subscribe(ticks)
      yield* left.publish(ticks, { n: 1 })
      yield* right.publish(ticks, { n: 2 })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(onLeft, 2))), [1, 2])
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(onRight, 2))), [1, 2])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: two connections to one file see each other’s events through bus_events', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const busOn = (context: Context.Context<SqlClient.SqlClient>) =>
        Effect.map(Layer.build(Layer.provide(layerSqlite({ pollIntervalMs: 5 }), Layer.succeedContext(context))), built => Context.get(built, EventBus))
      const first = yield* busOn(yield* Layer.build(SqlitePlatform.node({ filename })))
      const second = yield* busOn(yield* Layer.build(SqlitePlatform.node({ filename })))
      assert.strictEqual(first.backend, 'sqlite')
      const onSecond = yield* second.subscribe(ticks)
      yield* first.publish(ticks, { n: 1 })
      yield* first.publish(ticks, { n: 2 })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(onSecond, 2))), [1, 2])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: a topic marked onDisk false reaches this process and writes no bus_events row, an ordinary topic still writes one', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const context = yield* Layer.build(SqlitePlatform.node({ filename }))
      const bus = Context.get(yield* Layer.build(Layer.provide(layerSqlite({ pollIntervalMs: 5 }), Layer.succeedContext(context))), EventBus)
      const sql = Context.get(context, SqlClient.SqlClient)
      assert.strictEqual(bus.backend, 'sqlite')
      const onUnstored = yield* bus.subscribe(unstored)
      const onOrdinary = yield* bus.subscribe(ticks)
      yield* bus.publish(unstored, { n: 1 })
      yield* bus.publish(ticks, { n: 2 })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(onUnstored, 1))), [1])
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(onOrdinary, 1))), [2])
      const rows = yield* sql<{ readonly topic: string }>`SELECT topic FROM bus_events ORDER BY offset`
      assert.deepStrictEqual(
        rows.map(row => row.topic),
        ['test.ticks'],
      )
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: a topic marked onDisk false keeps its own values in offset order next to a follower that ingests other rows', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const writer = yield* sqliteBus({ filename, follow: false })
      const local = yield* sqliteBus({ filename, follow: true })
      const onUnstored = yield* local.subscribe(unstored)
      yield* writer.publish(ticks, { n: 1 })
      yield* local.publish(unstored, { n: 2 })
      yield* local.publish(unstored, { n: 3 })
      const delivered = yield* Stream.runCollect(Stream.take(onUnstored, 2))
      const offsets = [...delivered].map(delivery => (delivery._tag === 'Event' ? delivery.offset : -1))
      assert.strictEqual(offsets[1], (offsets[0] ?? 0) + 1)
      assert.deepStrictEqual(values(delivered), [2, 3])
    }).pipe(Effect.scoped),
  )

  it.live('over a memory transport, a topic marked onDisk false still reaches a second bus sharing it', () =>
    Effect.gen(function* () {
      const shared = yield* memoryTransport()
      const left = yield* EventBuses.overTransport({ transport: yield* shared.forBus })
      const right = yield* EventBuses.overTransport({ transport: yield* shared.forBus })
      const onRight = yield* right.subscribe(unstored)
      yield* left.publish(unstored, { n: 1 })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(onRight, 1))), [1])
    }).pipe(Effect.scoped),
  )

  it.live('a scripted turn reaches local subscribers in the same order over sqlite as in process, without the follower', () =>
    Effect.gen(function* () {
      const inProcess = yield* turnTrace(yield* EventBuses.inProcess())
      const overSqlite = yield* turnTrace(yield* sqliteBus({ filename: yield* temporaryFile, follow: false }))
      assert.deepStrictEqual(overSqlite, inProcess)
      assert.deepStrictEqual(inProcess, [
        'event StepStarted',
        'status step 1 started',
        'event TextDelta Hel',
        'event TextDelta lo',
        'event ApprovalNeeded shell',
        'status waiting for approval',
        'event StepFinished',
        'event TurnFinished',
        'status turn finished',
      ])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: a local publish first ingests what another process appended before it, in offset order', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const writer = yield* sqliteBus({ filename, follow: false })
      const local = yield* sqliteBus({ filename, follow: false })
      const onLocal = yield* local.subscribe(ticks)
      yield* writer.publish(ticks, { n: 1 })
      yield* writer.publish(ticks, { n: 2 })
      yield* local.publish(ticks, { n: 3 })
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.take(onLocal, 3))), [
        [1, 1],
        [2, 2],
        [3, 3],
      ])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: the follower delivers other processes’ rows and skips the ones this process already ingested', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const remote = yield* sqliteBus({ filename, follow: true })
      const local = yield* sqliteBus({ filename, follow: true })
      const onLocal = yield* local.subscribe(ticks)
      const onRemote = yield* remote.subscribe(ticks)
      yield* Effect.forEach([1, 2, 3], n => local.publish(ticks, { n }), { discard: true })
      yield* remote.publish(ticks, { n: 4 })
      yield* local.publish(ticks, { n: 5 })
      yield* remote.publish(ticks, { n: 6 })
      const expected = [1, 2, 3, 4, 5, 6].map(n => [n, n])
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.takeUntil(onLocal, isLast(6)))), expected)
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.takeUntil(onRemote, isLast(6)))), expected)
    }).pipe(Effect.scoped),
  )

  it.effect('sqlite retention keeps at most maxRows rows and none older than maxAgeMs', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const transport = yield* sqliteTransport({ retention: { maxRows: 5, maxAgeMs: 1_000 } })
      yield* Effect.forEach(
        Array.from({ length: 20 }, (_, n) => n),
        n => transport.append([{ topic: 'test.ticks', payload: JSON.stringify({ n }) }]),
        {
          discard: true,
        },
      )
      assert.strictEqual(yield* transport.prune, 15)
      const kept = yield* sql<{ readonly offset: number }>`SELECT offset FROM bus_events ORDER BY offset`
      assert.deepStrictEqual(
        kept.map(row => row.offset),
        [16, 17, 18, 19, 20],
      )
      yield* TestClock.adjust(1_001)
      yield* transport.append([{ topic: 'test.ticks', payload: JSON.stringify({ n: 21 }) }])
      assert.strictEqual(yield* transport.prune, 5)
      assert.deepStrictEqual(yield* transport.readAfter(0, 100), [{ offset: 21, topic: 'test.ticks', payload: '{"n":21}' }])
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(temporaryFile, filename => SqlitePlatform.node({ filename }))))),
  )

  // 2026-12-24: with nothing past the age, the search for such a row read every row: 12 s in 33 minutes on a busy server.
  it.effect('sqlite: a prune with nothing old looks at the oldest row only', () =>
    Effect.gen(function* () {
      const transport = yield* sqliteTransport({ retention: { maxAgeMs: 1_000 } })
      yield* transport.append([{ topic: 'test.ticks', payload: '{"n":1}' }])
      const { statements, tracer } = yield* recordStatements
      assert.strictEqual(yield* transport.prune.pipe(Effect.provideService(Tracer.Tracer, tracer)), 0)
      assert.isNotEmpty(statements)
      assert.deepStrictEqual(
        statements.filter(statement => /WHERE at </u.test(statement)),
        [],
      )
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(temporaryFile, filename => SqlitePlatform.node({ filename }))))),
  )

  // 2026-12-25: a search for the old rows by their time read every younger one too, 10 MB each minute on a busy server.
  it.effect('sqlite: a prune of old rows ends at the first row it keeps', () =>
    Effect.gen(function* () {
      const transport = yield* sqliteTransport({ retention: { maxAgeMs: 1_000 } })
      const append = (n: number) => transport.append([{ topic: 'test.ticks', payload: JSON.stringify({ n }) }])
      yield* append(1)
      yield* append(2)
      yield* TestClock.adjust(1_001)
      yield* append(3)
      const recorded = yield* recordStatements
      assert.strictEqual(yield* transport.prune.pipe(Effect.provideService(Tracer.Tracer, recorded.tracer)), 2)
      const deletes = recorded.statements.filter(statement => statement.startsWith('DELETE'))
      assert.lengthOf(deletes, 1)
      assert.match(deletes[0] ?? '', /WHERE offset < /u)
      assert.deepStrictEqual(
        (yield* transport.readAfter(0, 100)).map(row => row.offset),
        [3],
      )
      yield* TestClock.adjust(1_001)
      assert.strictEqual(yield* transport.prune, 1, 'also when no row is young enough to keep')
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(temporaryFile, filename => SqlitePlatform.node({ filename }))))),
  )

  it.effect('sqlite: an idle follower asks for the newest offset instead of reading the table every 100 ms', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const reads: Array<number> = []
      const transport = yield* sqliteTransport().pipe(Effect.provide(yield* Layer.build(SqlitePlatform.node({ filename }))))
      const counted: BusTransport = {
        ...transport,
        readAfter: (offset, limit) =>
          Effect.tap(transport.readAfter(offset, limit), () =>
            Effect.sync(() => {
              reads.push(offset)
            }),
          ),
      }
      yield* EventBuses.overTransport({ transport: counted })
      // Ten quiet seconds: the follower's first read, then nothing. Reading on every 100 ms tick made 100 reads here.
      yield* Effect.yieldNow
      yield* TestClock.adjust(10_000)
      yield* Effect.yieldNow
      assert.isAtMost(reads.length, 2)
    }).pipe(Effect.scoped),
  )

  it.effect('sqlite: the poll path still reads every pollIntervalMs, so the old behaviour stays switchable', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const reads: Array<number> = []
      const transport = yield* sqliteTransport({ notification: 'poll', pollIntervalMs: 100 }).pipe(
        Effect.provide(yield* Layer.build(SqlitePlatform.node({ filename }))),
      )
      const counted: BusTransport = {
        ...transport,
        readAfter: (offset, limit) =>
          Effect.tap(transport.readAfter(offset, limit), () =>
            Effect.sync(() => {
              reads.push(offset)
            }),
          ),
      }
      yield* EventBuses.overTransport({ transport: counted })
      yield* Effect.yieldNow
      const before = reads.length
      yield* TestClock.adjust(1_000)
      yield* Effect.yieldNow
      assert.strictEqual(reads.length - before, 10)
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: a follower parked in its wait delivers the next append, in order', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const writer = yield* sqliteBus({ filename, follow: false })
      const reader = yield* sqliteBus({ filename, follow: true })
      const pull = yield* Stream.toPull(yield* reader.subscribe(ticks))
      const until = (wanted: ReadonlyArray<number>) =>
        Effect.gen(function* () {
          const seen: Array<number | string> = []
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- reads in order until the follower caught up
          while (seen.length < wanted.length) seen.push(...values(yield* pull))

          return seen
        })
      yield* writer.publish(ticks, { n: 1 })
      yield* writer.publish(ticks, { n: 2 })
      // Held after two records, the follower is back in its wait: what a probe does next is what this pins.
      assert.deepStrictEqual(yield* until([1, 2]), [1, 2])
      yield* writer.publish(ticks, { n: 3 })
      assert.deepStrictEqual(yield* until([3]), [3])
    }).pipe(Effect.scoped),
  )

  // `notre serve --hot`: the old server appends a turn's last event while the page reconnects to the new one. The
  // page's history read passed that record, and the follower, asked only for something newer, slept on it.
  it.live('sqlite: a resuming subscriber that reads ahead of the follower does not hide the record from a live one', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const writer = yield* sqliteBus({ filename, follow: false })
      const reader = yield* heldBus(filename)
      const live = yield* reader.bus.subscribe(ticks)
      yield* writer.publish(ticks, { n: 1 })
      const resumed = yield* reader.bus.subscribe(ticks, { after: 0 })
      yield* reader.release
      // Nothing is published after it: a later record would wake the follower and hide the loss.
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.take(live, 1))), [[1, 1]])
      yield* writer.publish(ticks, { n: 2 })
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.takeUntil(live, isLast(2)))), [[2, 2]])
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.takeUntil(resumed, isLast(2)))), [
        [1, 1],
        [2, 2],
      ])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: the follower delivers a local write, batched values included, whose catch-up read failed', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const writer = yield* sqliteBus({ filename, follow: false })
      const reader = yield* heldBus(filename)
      const live = yield* reader.bus.subscribe(ticks)
      yield* writer.publish(ticks, { n: 1 })
      yield* reader.failNextRead
      // One write of two records: the batched value waits for the plain one and goes with it.
      yield* reader.bus.publish(ticks, { n: 2 }, { batched: true })
      yield* reader.bus.publish(ticks, { n: 3 })
      yield* reader.release
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.takeUntil(live, isLast(3)))), [
        [1, 1],
        [2, 2],
        [3, 3],
      ])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: a bounded batch read delivers a backlog in order, every read carrying the batch size', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const writer = yield* sqliteBus({ filename, follow: false })
      const limits: Array<number> = []
      const transport = yield* sqliteTransport().pipe(Effect.provide(yield* Layer.build(SqlitePlatform.node({ filename }))))
      const counted: BusTransport = {
        ...transport,
        readAfter: (offset, limit) =>
          Effect.tap(transport.readAfter(offset, limit), () =>
            Effect.sync(() => {
              limits.push(limit)
            }),
          ),
      }
      const reader = yield* EventBuses.overTransport({ transport: counted, batchSize: 2 })
      const onReader = yield* reader.subscribe(ticks)
      yield* Effect.forEach([1, 2, 3, 4, 5], n => writer.publish(ticks, { n }), { discard: true })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(onReader, 5))), [1, 2, 3, 4, 5])
      // Five records at two a read: the follower never asks for more than the configured batch.
      assert.isAtLeast(limits.length, 3)
      assert.isTrue(limits.every(limit => limit === 2))
    }).pipe(Effect.scoped),
  )

  it.effect('in process: a subscriber that starts after an offset gets every event after it, then live', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess()
      yield* Effect.forEach([1, 2, 3, 4, 5, 6], n => bus.publish(ticks, { n }), { discard: true })
      const resumed = yield* bus.subscribe(ticks, { after: 3 })
      yield* Effect.forEach([7, 8], n => bus.publish(ticks, { n }), { discard: true })
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.take(resumed, 5))), [
        [4, 4],
        [5, 5],
        [6, 6],
        [7, 7],
        [8, 8],
      ])
    }).pipe(Effect.scoped),
  )

  it.effect('in process: a resume offset the topic dropped arrives as one Lagged, then the retained events', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess({ capacity: 2 })
      yield* Effect.forEach([1, 2, 3, 4, 5, 6, 7], n => bus.publish(ticks, { n }), { discard: true })
      const resumed = yield* bus.subscribe(ticks, { after: 1 })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(resumed, 3))), ['lagged 2..5', 6, 7])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: a subscription after an offset replays records another process appended before it subscribed', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const writer = yield* sqliteBus({ filename, follow: false })
      yield* writer.publish(ticks, { n: 1 })
      yield* writer.publish(ticks, { n: 2 })
      yield* writer.publish(other, { n: 99 })
      // A second process: it starts at the transport head, so only a resume cursor reaches the earlier rows.
      const reader = yield* sqliteBus({ filename, follow: true })
      const resumed = yield* reader.subscribe(ticks, { after: 0 })
      yield* writer.publish(ticks, { n: 3 })
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.takeUntil(resumed, isLast(3)))), [
        [1, 1],
        [2, 2],
        // The `test.other` record took offset 3: offsets are shared by every topic on one home, so the resume cursor
        // names a position in the transport, not a count of this topic's events.
        [4, 3],
      ])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: a resume cursor the transport pruned arrives as one Lagged before the retained records', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const writer = yield* sqliteBus({ filename, follow: false })
      yield* Effect.forEach([1, 2, 3, 4, 5], n => writer.publish(ticks, { n }), { discard: true })
      // Retention keeps the last two rows, so offsets 1..3 are gone for anyone resuming from 0.
      const transport = yield* sqliteTransport({ retention: { maxRows: 2 } }).pipe(Effect.provide(yield* Layer.build(SqlitePlatform.node({ filename }))))
      assert.strictEqual(yield* transport.prune, 3)
      const reader = yield* sqliteBus({ filename, follow: true })
      const resumed = yield* reader.subscribe(ticks, { after: 0 })
      const deliveries = yield* Stream.runCollect(Stream.take(resumed, 3))
      assert.deepStrictEqual(values(deliveries), ['lagged 1..3', 4, 5])
    }).pipe(Effect.scoped),
  )

  describe('a resuming subscriber that reads slowly', () => {
    const upTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1)
    /** A sqlite bus that reads two records at a time, with the offset each read started after. */
    const pagedBus = (options: { readonly filename: string; readonly capacity?: number; readonly maxRows?: number }) =>
      Effect.gen(function* () {
        const reads: Array<number> = []
        const rows: Array<number> = []
        const transport = yield* sqliteTransport({ retention: { maxRows: options.maxRows ?? 1_000 } }).pipe(
          Effect.provide(yield* Layer.build(SqlitePlatform.node({ filename: options.filename }))),
        )
        const counted: BusTransport = {
          ...transport,
          readAfter: (offset, limit) =>
            Effect.andThen(
              Effect.sync(() => reads.push(offset)),
              Effect.tap(transport.readAfter(offset, limit), page => Effect.sync(() => rows.push(page.length))),
            ),
          wait: () => Effect.never,
        }
        const bus = yield* EventBuses.overTransport({ transport: counted, batchSize: 2, capacity: options.capacity })
        yield* Effect.yieldNow
        reads.length = 0
        rows.length = 0

        return { bus, reads, rows, transport }
      })

    // 2026-12-24: a page that fell behind was cut off and resumed every 64 events, and each resume read the log to its
    // end before it delivered one: 142 MB in 25 seconds with nobody doing anything.
    it.effect('sqlite: reads the log as far as it was asked for, not to its end', () =>
      Effect.gen(function* () {
        const filename = yield* temporaryFile
        const writer = yield* sqliteBus({ filename, follow: false })
        yield* Effect.forEach(upTo(40), n => writer.publish(ticks, { n }), { discard: true })
        const { bus, reads } = yield* pagedBus({ filename })
        const resumed = yield* bus.subscribe(ticks, { after: 0 })
        assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(resumed, 1))), [1])
        assert.deepStrictEqual(reads, [0])
      }).pipe(Effect.scoped),
    )

    it.effect('sqlite: a page cut off every 64 events gets each one once, and twice the backlog reads twice the rows', () =>
      Effect.gen(function* () {
        const rowsFor = Effect.fn(function* (backlog: number) {
          const filename = yield* temporaryFile
          const writer = yield* sqliteBus({ filename, follow: false })
          yield* Effect.forEach(upTo(backlog), n => writer.publish(ticks, { n }), { discard: true })
          const { bus, rows } = yield* pagedBus({ filename })
          const seen: Array<number | string> = []
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each resume starts where the last one was cut off
          while (seen.length < backlog) seen.push(...values(yield* Stream.runCollect(Stream.take(yield* bus.subscribe(ticks, { after: seen.length }), 64))))
          assert.deepStrictEqual(seen, upTo(backlog))

          return rows.reduce((sum, count) => sum + count, 0)
        })
        assert.deepStrictEqual([yield* rowsFor(256), yield* rowsFor(512)], [256, 512])
      }).pipe(Effect.scoped),
    )

    it.effect('sqlite: events published between two pages arrive once each, also when the topic no longer keeps them in memory', () =>
      Effect.gen(function* () {
        const filename = yield* temporaryFile
        const { bus } = yield* pagedBus({ filename, capacity: 3 })
        yield* Effect.forEach(upTo(4), n => bus.publish(ticks, { n }), { discard: true })
        const pull = yield* Stream.toPull(yield* bus.subscribe(ticks, { after: 0 }))
        const seen = [...values(yield* pull)]
        yield* Effect.forEach([5, 6, 7, 8, 9, 10], n => bus.publish(ticks, { n }), { discard: true })
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the next page starts where this one ended
        while (seen.at(-1) !== 10) seen.push(...values(yield* pull))
        yield* bus.publish(ticks, { n: 11 })
        assert.deepStrictEqual([...seen, ...values(yield* pull)], upTo(11))
      }).pipe(Effect.scoped),
    )

    it.effect('sqlite: what retention drops between two pages is said as one Lagged', () =>
      Effect.gen(function* () {
        const filename = yield* temporaryFile
        const { bus, transport } = yield* pagedBus({ filename, maxRows: 2 })
        yield* Effect.forEach(upTo(10), n => bus.publish(ticks, { n }), { discard: true })
        const pull = yield* Stream.toPull(yield* bus.subscribe(ticks, { after: 0 }))
        const seen = [...values(yield* pull)]
        assert.strictEqual(yield* transport.prune, 8)
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the next page starts where this one ended
        while (seen.at(-1) !== 10) seen.push(...values(yield* pull))
        assert.deepStrictEqual(seen, [1, 2, 'lagged 3..8', 9, 10])
      }).pipe(Effect.scoped),
    )
  })

  describe('batched publishes', () => {
    /** A sqlite bus whose follower is parked, and the size of every write it made. */
    const countedBus = (options: { readonly filename: string; readonly batchMs?: number }) =>
      Effect.gen(function* () {
        const writes: Array<number> = []
        const transport = yield* sqliteTransport().pipe(Effect.provide(yield* Layer.build(SqlitePlatform.node({ filename: options.filename }))))
        const counted: BusTransport = {
          ...transport,
          append: records =>
            Effect.andThen(
              Effect.sync(() => writes.push(records.length)),
              transport.append(records),
            ),
          wait: () => Effect.never,
        }
        const bus = yield* EventBuses.overTransport({ transport: counted, batchMs: options.batchMs })

        return { bus, writes }
      })
    const upTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1)

    it.effect('sqlite: values published as batched within one interval share one write and keep their order', () =>
      Effect.gen(function* () {
        const { bus, writes } = yield* countedBus({ filename: yield* temporaryFile })
        const stream = yield* bus.subscribe(ticks)
        yield* Effect.forEach(upTo(40), n => bus.publish(ticks, { n }, { batched: true }), { discard: true })
        yield* Effect.yieldNow
        yield* TestClock.adjust(50)
        assert.deepStrictEqual(
          offsets(yield* Stream.runCollect(Stream.take(stream, 40))),
          upTo(40).map(n => [n, n]),
        )
        assert.deepStrictEqual(writes, [40])
      }).pipe(Effect.scoped),
    )

    it.effect('sqlite: the next value published at once, on any topic, writes and delivers what waited before it', () =>
      Effect.gen(function* () {
        const { bus, writes } = yield* countedBus({ filename: yield* temporaryFile })
        const onTicks = yield* Stream.toPull(yield* bus.subscribe(ticks))
        const onOther = yield* Stream.toPull(yield* bus.subscribe(other))
        yield* bus.publish(ticks, { n: 1 }, { batched: true })
        yield* bus.publish(ticks, { n: 2 }, { batched: true })
        assert.deepStrictEqual(writes, [])
        yield* bus.publish(other, { n: 3 })
        // No clock moved: a subscriber of either topic already holds its events.
        assert.deepStrictEqual(offsets(yield* onTicks), [
          [1, 1],
          [2, 2],
        ])
        assert.deepStrictEqual(offsets(yield* onOther), [[3, 3]])
        assert.deepStrictEqual(writes, [3])
      }).pipe(Effect.scoped),
    )

    it.effect('sqlite: what still waits when the bus closes is written, so another process reads it', () =>
      Effect.gen(function* () {
        const filename = yield* temporaryFile
        yield* Effect.scoped(Effect.flatMap(countedBus({ filename }), ({ bus }) => bus.publish(ticks, { n: 1 }, { batched: true })))
        const reader = yield* sqliteBus({ filename, follow: false })
        assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.take(yield* reader.subscribe(ticks, { after: 0 }), 1))), [[1, 1]])
      }).pipe(Effect.scoped),
    )

    it.effect('sqlite: batchMs 0 writes each value on its own, delivered before publish returns', () =>
      Effect.gen(function* () {
        const { bus, writes } = yield* countedBus({ filename: yield* temporaryFile, batchMs: 0 })
        const pull = yield* Stream.toPull(yield* bus.subscribe(ticks))
        yield* Effect.forEach([1, 2], n => bus.publish(ticks, { n }, { batched: true }), { discard: true })
        assert.deepStrictEqual(values(yield* pull), [1, 2])
        assert.deepStrictEqual(writes, [1, 1])
      }).pipe(Effect.scoped),
    )
  })

  it.effect('in process: an offset past the end of the log is said at once, then every retained event and the live ones follow', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess({ capacity: 3 })
      // A new process: its log is empty, and the subscriber still holds an offset of the last one.
      const early = yield* bus.subscribe(ticks, { after: 40 })
      assert.deepStrictEqual(yield* Stream.runCollect(Stream.take(early, 1)), [restarted(0)])
      yield* Effect.forEach([1, 2, 3, 4, 5], n => bus.publish(ticks, { n }), { discard: true })
      const late = yield* bus.subscribe(ticks, { after: 40 })
      yield* bus.publish(ticks, { n: 6 })
      const [notice, ...rest] = yield* Stream.runCollect(Stream.takeUntil(late, isLast(6)))
      assert.deepInclude(notice, { _tag: 'Lagged', restarted: true })
      assert.deepStrictEqual(values(rest).slice(-3), [4, 5, 6])
    }).pipe(Effect.scoped),
  )

  it.effect('in process: the last offset of the log is not past its end, also on a topic that stayed quiet', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess()
      yield* bus.publish(ticks, { n: 1 })
      yield* Effect.forEach([1, 2, 3], n => bus.publish(other, { n }), { discard: true })
      const resumed = yield* bus.subscribe(ticks, { after: 4 })
      yield* bus.publish(ticks, { n: 2 })
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.take(resumed, 1))), [[5, 2]])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: a database restored from a backup hands out offsets again; a subscriber from before the restore is told', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const restored = `${filename}.restored`
      const writer = yield* sqliteBus({ filename, follow: false })
      yield* Effect.forEach([1, 2], n => writer.publish(ticks, { n }), { discard: true })
      const sql = yield* Effect.provide(SqlClient.SqlClient, yield* Layer.build(SqlitePlatform.node({ filename })))
      yield* sql`VACUUM INTO ${restored}`
      yield* Effect.forEach([3, 4, 5, 6], n => writer.publish(ticks, { n }), { discard: true })

      const reader = yield* sqliteBus({ filename: restored, follow: true })
      const resumed = yield* reader.subscribe(ticks, { after: 6 })
      yield* reader.publish(ticks, { n: 7 })
      const deliveries = yield* Stream.runCollect(Stream.takeUntil(resumed, isLast(7)))
      assert.deepStrictEqual(deliveries[0], restarted(0))
      // Offset 3 names another event than it did before the restore.
      assert.deepStrictEqual(offsets(deliveries.slice(1)), [
        [1, 1],
        [2, 2],
        [3, 7],
      ])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: retention that empties the table does not restart the offsets, also for the next process', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const writer = yield* sqliteBus({ filename, follow: false })
      yield* Effect.forEach([1, 2, 3], n => writer.publish(ticks, { n }), { discard: true })
      const sql = yield* Effect.provide(SqlClient.SqlClient, yield* Layer.build(SqlitePlatform.node({ filename })))
      yield* sql`DELETE FROM bus_events`
      const reader = yield* sqliteBus({ filename, follow: true })
      // An offset of another log is told apart from an old one of this log even with nothing left to replay.
      const foreign = yield* reader.subscribe(ticks, { after: 50 })
      const resumed = yield* reader.subscribe(ticks, { after: 3 })
      yield* reader.publish(ticks, { n: 4 })
      assert.deepStrictEqual(offsets(yield* Stream.runCollect(Stream.take(resumed, 1))), [[4, 4]])
      // The live event has a lower offset than the one asked for, and still follows the notice.
      const [notice, ...live] = yield* Stream.runCollect(Stream.take(foreign, 2))
      assert.deepStrictEqual(notice, restarted(3))
      assert.deepStrictEqual(offsets(live), [[4, 4]])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: a resumed subscriber whose replay starts with a batch of other topics gets no gap that is not there', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const writer = yield* sqliteBus({ filename, follow: false })
      // Longer than one read of the replay, so its second batch is the first that holds this topic.
      yield* Effect.forEach(
        Array.from({ length: 600 }, (_, n) => n),
        n => writer.publish(other, { n }),
        { discard: true },
      )
      yield* writer.publish(ticks, { n: 1 })
      const reader = yield* sqliteBus({ filename, follow: true })
      const resumed = yield* reader.subscribe(ticks, { after: 0 })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(resumed, 1))), [1])
    }).pipe(Effect.scoped),
  )
})
