import { Effect, PubSub } from 'effect'
import type { BusRecord, BusTransport } from './bus.ts'

/**
 * A transport held in memory and shared by every bus given the same instance: the reference implementation of the
 * `BusTransport` contract (a socket transport to a remote installation implements the same seven members), and a way to
 * run several kernels in one process as if they were separate processes. `maxRecords` bounds it.
 */
export const memoryTransport = Effect.fn('memory transport')(function* (options: { readonly maxRecords?: number } = {}) {
  const maxRecords = options.maxRecords ?? 10_000
  const records: Array<BusRecord> = []
  let offset = 0
  const appended = yield* PubSub.sliding<void>(1)

  /** Each bus over this transport waits on its own subscription, so one wake-up reaches every follower. */
  const forBus = Effect.map(PubSub.subscribe(appended), (wakeups): BusTransport => ({
    name: 'memory',
    onDisk: false,
    head: Effect.sync(() => offset),
    append: added =>
      Effect.andThen(
        Effect.sync(() =>
          added.map(record => {
            offset += 1
            records.push({ offset, topic: record.topic, payload: record.payload })
            return offset
          }),
        ),
        assigned => Effect.as(PubSub.publish(appended, undefined), assigned),
      ),
    readAfter: (after, limit) => Effect.sync(() => records.filter(record => record.offset > after).slice(0, limit)),
    wait: () => PubSub.take(wakeups),
    prune: Effect.sync(() => records.splice(0, Math.max(0, records.length - maxRecords)).length),
  }))
  return { forBus, size: Effect.sync(() => records.length) }
})
