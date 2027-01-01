// @vitest-environment happy-dom
import { SqliteClient } from '@effect/sql-sqlite-node'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { usagePlugin } from '@notrecode/usage'
import { usageDashboard, type UsageDashboard } from '@notrecode/usage/contracts'
import { UsageStore } from '@notrecode/usage/store'
import { sqlUsageStore } from '@notrecode/usage/store-sql'
import { Effect, Layer } from 'effect'
import { UsageFormat } from '../src/ui/usage-format.ts'
import { defaultFilters } from '../src/ui/usage-model.ts'
import { LoadRuns, LoadDashboard, LoadRequests, ReadInstance, UsageMessage, UsageNoDeps, UsageUrl, usageUrl } from '../src/ui/usage.ts'

/**
 * Archived days kept no thread or harness at first, and single calls are stored for 30 days. A view that misses some of
 * its window says from when it counts, on the card it is about, and says nothing when it misses nothing.
 */

const now = Date.UTC(2026, 11, 25, 6)
const before = Date.UTC(2026, 10, 25)
const store = Layer.orDie(sqlUsageStore.pipe(Layer.provide(SqliteClient.layer({ filename: ':memory:' }))))

const overview = (missing: Pick<UsageDashboard, 'threadsUncountedBefore' | 'latenciesUncountedBefore'>) =>
  Effect.gen(function* () {
    globalThis.history.replaceState(null, '', '/')
    // One call outside any thread: the page draws its cards, and the list of threads is empty.
    yield* (yield* UsageStore).append({
      provider: 'anthropic',
      model: 'opus',
      participant: 'agent:a',
      account: null,
      project: null,
      inputTokens: 100,
      outputTokens: 20,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      costMicros: 1_000,
      measured: true,
      purpose: 'agent',
      outcome: 'succeeded',
      durationMs: 900,
      ttftMs: 200,
      reason: null,
      at: now - 3_600_000,
    })
    // SAFETY: `makeKernel` builds the runner's full kernel; this test drives only the usage operations it carries.
    const kernel = (yield* makeKernel([usagePlugin])) as KernelShape
    const dashboard = yield* kernel.invoke(usageDashboard, {
      ...UsageUrl.windowOf(defaultFilters, now),
      grain: 'day',
      group: 'model',
      utcOffsetMinutes: -new Date(now).getTimezoneOffset(),
    })
    const s = yield* HtmlScene.make(UsageNoDeps, {})
    s.resolve(ReadInstance, UsageMessage.Placed({ scope: '' }))
      .resolve(usageUrl.reading, usageUrl.defaults)
      .resolve(LoadRuns, UsageMessage.LoadedRuns({ key: UsageUrl.dashboardKey(usageUrl.defaults), stats: { sampled: 0, rows: [] } }))
      .resolve(
        LoadDashboard,
        UsageMessage.LoadedDashboard({ key: UsageUrl.dashboardKey(defaultFilters), dashboard: { ...dashboard, ...missing }, titles: {}, now }),
      )

    return s
  }).pipe(Effect.provide(store))

const requests = (uncountedBefore?: number) =>
  Effect.map(HtmlScene.make(UsageNoDeps, {}), s =>
    s
      .resolve(ReadInstance, UsageMessage.Placed({ scope: '' }))
      .resolve(usageUrl.reading, { ...usageUrl.defaults, tab: 'requests' })
      .resolve(
        LoadRequests,
        UsageMessage.LoadedRequests({
          key: UsageUrl.requestsKey(defaultFilters, { outcome: '', search: '' }, 0),
          requests: [],
          total: 0,
          ...(uncountedBefore === undefined ? {} : { uncountedBefore }),
          outcomes: { succeeded: 0, failed: 0, aborted: 0 },
          titles: {},
          append: false,
          now,
        }),
      ),
  )

describe('a Usage view that misses its oldest calls', () => {
  it.effect('says from when the threads count, and how many days the percentiles cover', () =>
    Effect.gen(function* () {
      const s = yield* overview({ threadsUncountedBefore: before, latenciesUncountedBefore: before })
      s.expect(Locator.inside(Locator.attr('id', 'usage-top-threads'), Locator.text(UsageFormat.uncounted(before)))).toExist()
      s.expect(Locator.text('Time to first token and duration, answered calls of the last 30 days')).toExist()
      // An empty list is not "no call ran" while calls are missing from it.
      s.expect(Locator.text('No call ran in a thread in this window.')).toBeAbsent()
    }),
  )

  it.effect('says nothing when no call is missing', () =>
    Effect.gen(function* () {
      const s = yield* overview({})
      s.expect(Locator.text('are not counted in this view yet')).toBeAbsent()
      s.expect(Locator.text('of the last 30 days')).toBeAbsent()
      s.expect(Locator.text('No call ran in a thread in this window.')).toExist()
    }),
  )

  it.effect('says how far back single requests are listed', () =>
    Effect.gen(function* () {
      const line = Locator.attr('data-part', 'usage-requests-kept')
      const partial = yield* requests(before)
      partial.expect(line).toHaveText('Single requests are listed for the last 30 days.')
      const whole = yield* requests()
      whole.expect(line).toBeAbsent()
    }),
  )
})
