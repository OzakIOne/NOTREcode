import { SqliteClient } from '@effect/sql-sqlite-node'
import { expect, it } from '@effect/vitest'
import { Clock, Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { makeSaved } from '../src/saved.ts'
import { type LocalAccount, sweep } from '../src/sweep.ts'

const minute = 60000
const day = 24 * 60 * minute
const database = SqliteClient.layer({ filename: ':memory:' })

interface World {
  usedPercent: number
  refusedUntil: number | null
  news: 'none' | 'announced'
  broken: boolean
  expiresAt: number
}

/** One switched-on account and a Codex in memory that counts how often it is started; a test changes what either of them says. */
const running = Effect.gen(function* () {
  const store = yield* makeSaved
  yield* store.configure({ account: 'emi', identity: 'signed-in', enabled: true, minutes: 5 }, true)
  const world: World = { usedPercent: 20, refusedUntil: null, news: 'none', broken: false, expiresAt: 30 * day }
  const starts: number[] = []
  const sent: number[] = []
  const profile = () =>
    Effect.succeed<LocalAccount>({
      name: 'Emi',
      directory: '/nowhere',
      limit: 100,
      refusedUntil: world.refusedUntil,
      week: { usedPercent: world.usedPercent, refillsAt: 6 * day },
      lift: Effect.void,
    })
  const open = () =>
    Effect.gen(function* () {
      starts.push((yield* Clock.currentTimeMillis) / minute)
      if (world.broken) return yield* Effect.fail('no answer')
      const credits = sent.length ? [] : [{ id: 'a7', status: 'available', resetType: 'codexRateLimits', expiresAt: world.expiresAt / 1000 }]

      return {
        read: Effect.succeed({
          accountId: 'signed-in',
          rateLimits: {
            limitId: 'codex',
            primary: null,
            secondary: { windowDurationMins: 10080, usedPercent: world.usedPercent, resetsAt: (6 * day) / 1000 },
          },
          rateLimitResetCredits: { availableCount: credits.length, credits },
        }),
        consume: () =>
          Effect.map(Clock.currentTimeMillis, now => {
            sent.push(now / minute)
            return { outcome: 'reset' }
          }),
      }
    })
  const pass = sweep(store, { profile, open, news: Effect.sync(() => world.news), tell: () => Effect.void })
  const minutes = (count: number) => pass.pipe(Effect.andThen(TestClock.adjust('1 minute')), Effect.repeat({ times: count - 1 }))

  return { world, starts, sent, minutes }
})

it.effect('a quiet account starts Codex every half hour, not every minute', () =>
  Effect.gen(function* () {
    const { starts, sent, minutes } = yield* running
    yield* minutes(24 * 60)
    expect(starts).toHaveLength(48)
    expect(sent).toEqual([])
  }).pipe(Effect.provide(database)),
)

it.effect('a reset that expires between two slow reads is used in its last 5 minutes', () =>
  Effect.gen(function* () {
    const { world, starts, sent, minutes } = yield* running
    world.expiresAt = 50 * minute
    yield* minutes(60)
    expect(sent).toEqual([45])
    // The one after the use sees that the usage dropped.
    expect(starts).toEqual([0, 30, 45, 46])
  }).pipe(Effect.provide(database)),
)

it.effect('a failed read waits longer each time, but never past an expiry that is already known', () =>
  Effect.gen(function* () {
    const { world, starts, sent, minutes } = yield* running
    world.expiresAt = 200 * minute
    yield* minutes(1)
    world.broken = true
    yield* minutes(196)
    expect(starts).toEqual([0, 30, 31, 33, 37, 45, 61, 91, 121, 151, 181, 195, 196])
    world.broken = false
    yield* minutes(5)
    expect(sent).toEqual([197])
  }).pipe(Effect.provide(database)),
)

it.effect('a used-up week that has to wait is read once, and again when what it waits for changes', () =>
  Effect.gen(function* () {
    const { world, starts, sent, minutes } = yield* running
    yield* minutes(10)
    world.usedPercent = 100
    world.news = 'announced'
    yield* minutes(20)
    expect(starts).toEqual([0, 10])
    world.news = 'none'
    yield* minutes(1)
    expect(starts).toEqual([0, 10, 30])
    expect(sent).toEqual([30])
  }).pipe(Effect.provide(database)),
)

it.effect('a refusal is reason enough to look, even while the stored usage is low', () =>
  Effect.gen(function* () {
    const { world, starts, minutes } = yield* running
    yield* minutes(10)
    world.refusedUntil = 6 * day
    yield* minutes(10)
    expect(starts).toEqual([0, 10])
  }).pipe(Effect.provide(database)),
)
