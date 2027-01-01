import { defineScenes } from '@notrecode/ui-scenes/contracts'
import { severalAccounts, singleAccounts } from './forecast-fixture.ts'
import type { QuotaForecast } from '../src/usage-forecast-contracts.ts'
import type { UsageBucket, UsageDashboard, UsageTotals } from '../src/usage-contracts.ts'

/**
 * The Usage plugin's meter line scenes (`src/ui/thread-meter.ts`, owner round 38): dshfiles' two pills, Thread
 * statistics and Token usage opened, and a phone. The thread-meter feature in `features.json` names them; the file lives
 * in the usage plugin folder that owns them.
 *
 * The `usage-chart-*` scenes are the Usage page over 30 days and over a year, one bar a day: the two lengths whose bars
 * and dates `test/usage-charts.system.test.ts` measures in a real browser.
 *
 * The `usage-forecast*` scenes are Quota's Forecast view, over the accounts of
 * `forecast-fixture.ts`.
 */

/** Invented totals for the meter scenes: round-ish, and each shape the formatter must handle (grouping, K/M, cents). */
const threadUsage = {
  turns: 42,
  steps: 1284,
  tokens: 412_512_000,
  cacheHit: 96.5,
  costMicros: 1_234_500_000,
  uncachedInputTokens: 12_000,
  cachedInputTokens: 402_000_000,
  cacheWriteTokens: 9_000_000,
  outputTokens: 1_500_000,
  tokensPerSecond: 64.2,
}

const meterFixtures = [
  { operation: 'usage.watchThread', reply: { ok: true as const, output: threadUsage } },
  {
    operation: 'usage.threadTiming',
    reply: {
      ok: true as const,
      output: { llmMs: 1_815_000, toolMs: 612_000, turnMs: 2_100_000, activeMs: 1_980_000, ttftMs: 2_400, tokensPerSecond: 58.6 },
    },
  },
]

const day = 86_400_000

/** The days end on 5 December 2026, the day a scene's clock stands at. */
const lastDay = Date.UTC(2026, 11, 5)

/** One day's calls on one model: busier in the week than at its end, and never none, so every column has a bar. */
const bucketOf = (start: number): UsageBucket => {
  const weekday = new Date(start).getUTCDay()
  const requests = (weekday === 0 || weekday === 6 ? 4 : 14) + (new Date(start).getUTCDate() % 7)
  const tokens = { uncachedTokens: requests * 9_000, cachedTokens: requests * 80_000, cacheWriteTokens: requests * 6_000, outputTokens: requests * 3_000 }
  return {
    start,
    series: [{ requests, tokens: requests * 98_000, costMicros: requests * 160_000 }],
    ...tokens,
    requests,
    failures: 0,
    ttftP50: 900,
    ttftP90: 2_100,
    durationP50: 9_000,
    durationP90: 21_000,
  }
}

/**
 * Three invented models for the cache hit card, costliest first: the first two stay steady and one of them has a day with
 * too few calls to say (a gap in its line); the third was steady and falls over its last four days.
 */
const cacheModels = (buckets: ReadonlyArray<UsageBucket>) => {
  const models = [
    { key: 'example-lab/ember-large', requests: () => 60, hit: (index: number) => 95.5 - (index % 4) * 0.4 },
    { key: 'example-lab/quill-small', requests: (index: number) => (index === 10 ? 5 : 45), hit: (index: number) => 97 - (index % 3) * 0.5 },
    { key: 'example-ai/atlas-1', requests: () => 25, hit: (index: number) => (index < buckets.length - 4 ? 90 + (index % 2) : 76 + (index % 3)) },
  ]
  return models.map(model => ({
    key: model.key,
    points: buckets.map((bucket, index) => {
      const requests = model.requests(index)
      const inputTokens = requests * 10_000
      return { start: bucket.start, requests, inputTokens, cachedTokens: Math.round((inputTokens * model.hit(index)) / 100) }
    }),
  }))
}

/** The page's answers for the last `days` days, every figure added up from the bars. */
const chartFixtures = (days: number, withCache = false) => {
  const from = lastDay - (days - 1) * day
  const buckets = Array.from({ length: days }, (_, index) => bucketOf(from + index * day))
  const sum = (of: (bucket: UsageBucket) => number) => buckets.reduce((total, bucket) => total + of(bucket), 0)
  const requests = sum(bucket => bucket.requests)
  const cachedTokens = sum(bucket => bucket.cachedTokens)
  const cacheWriteTokens = sum(bucket => bucket.cacheWriteTokens)
  const inputTokens = sum(bucket => bucket.uncachedTokens) + cachedTokens + cacheWriteTokens
  const outputTokens = sum(bucket => bucket.outputTokens)
  const costMicros = requests * 160_000
  const totals: UsageTotals = {
    requests,
    failures: 0,
    threads: 1,
    inputTokens,
    cachedTokens,
    cacheWriteTokens,
    outputTokens,
    costMicros,
    estimatedCalls: 0,
  }
  const none: UsageTotals = {
    requests: 0,
    failures: 0,
    threads: 0,
    inputTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    costMicros: 0,
    estimatedCalls: 0,
  }
  const noMisses = { newText: 0, compaction: 0, expired: 0, rewritten: 0, firstCall: 0, switched: 0, unclassified: 0 }
  const amount = { requests, tokens: inputTokens + outputTokens, costMicros }
  const dashboard: UsageDashboard = {
    from,
    to: lastDay + day,
    previousFrom: from - days * day,
    grain: 'day',
    group: 'model',
    totals,
    previous: none,
    cacheMisses: { current: { ...noMisses, newText: inputTokens - cachedTokens }, previous: noMisses },
    series: ['anthropic/claude-opus-4.5'],
    other: false,
    cacheByModel: withCache ? cacheModels(buckets) : [],
    buckets,
    rows: [{ key: 'anthropic/claude-opus-4.5', ...totals }],
    shares: {
      model: [{ key: 'anthropic/claude-opus-4.5', ...amount }],
      account: [{ key: 'claude-work', ...amount }],
      project: [{ key: '/home/me/dev/site', ...amount }],
      purpose: [{ key: 'agent', ...amount }],
    },
    days: buckets.map(bucket => ({ start: bucket.start, requests: bucket.requests, tokens: bucket.requests * 98_000, costMicros: bucket.requests * 160_000 })),
    topThreads: [{ thread: 't1', project: '/home/me/dev/site', ...amount }],
  }
  return [
    ...(days === 1
      ? []
      : [
          {
            operation: 'usage.runStats',
            reply: {
              ok: true as const,
              output: {
                sampled: days === 365 ? 0 : 1000,
                ...(days === 30 ? { since: lastDay - 2 * day } : {}),
                rows:
                  days === 365
                    ? []
                    : [
                        {
                          route: { provider: 'claude-code', model: 'Opus 5.6', harness: 'Claude Code' },
                          mixed: false,
                          runs: 200,
                          completed: 186,
                          stopped: 11,
                          failed: 3,
                          medianMs: 48000,
                          p90Ms: 120000,
                          tokensPerRun: 125000,
                          measuredRuns: 197,
                        },
                        {
                          route: null,
                          mixed: false,
                          runs: 6,
                          completed: 3,
                          stopped: 3,
                          failed: 0,
                          medianMs: 9000,
                          p90Ms: 40000,
                          tokensPerRun: null,
                          measuredRuns: 0,
                        },
                        {
                          route: { provider: 'codex', model: 'GPT-6.3 Astra', harness: 'Codex' },
                          mixed: false,
                          runs: 150,
                          completed: 141,
                          stopped: 9,
                          failed: 0,
                          medianMs: 75000,
                          p90Ms: 210000,
                          tokensPerRun: 110000,
                          measuredRuns: 150,
                        },
                        {
                          route: { provider: 'deepseek', model: 'DeepSeek V4.1 Flash', harness: 'OpenCode Go' },
                          mixed: false,
                          runs: 90,
                          completed: 84,
                          stopped: 5,
                          failed: 1,
                          medianMs: 20000,
                          p90Ms: 55000,
                          tokensPerRun: 96000,
                          measuredRuns: 88,
                        },
                      ],
              },
            },
          },
        ]),
    { operation: 'usage.dashboard', reply: { ok: true as const, output: dashboard } },
    { operation: 'usage.report', reply: { ok: true as const, output: { groups: [] } } },
    { operation: 'threads.list', reply: { ok: true as const, output: { threads: [], next: null, empty: [] } } },
    { operation: 'accounts.list', reply: { ok: true as const, output: [] } },
  ]
}

const forecastFixtures = (forecast: QuotaForecast) => [
  ...chartFixtures(7),
  { operation: 'usage.quotaForecast', reply: { ok: true as const, output: forecast } },
]

export default defineScenes({
  plugin: 'usage',
  scenes: [
    {
      id: 'usage-empty',
      label: 'Nothing measured yet: no meter',
      state: 'empty',
      viewport: 'desktop',
      drawsNothing: 'a thread with no model call has no meter',
      fixtures: [
        {
          operation: 'usage.watchThread',
          reply: {
            ok: true as const,
            output: {
              turns: 0,
              steps: 0,
              tokens: 0,
              cacheHit: 0,
              costMicros: 0,
              uncachedInputTokens: 0,
              cachedInputTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 0,
              tokensPerSecond: null,
            },
          },
        },
        {
          operation: 'usage.threadTiming',
          reply: { ok: true as const, output: { llmMs: 0, toolMs: 0, turnMs: 0, activeMs: 0, ttftMs: 0, tokensPerSecond: 0 } },
        },
      ],
    },
    {
      id: 'usage-loading',
      label: 'Reading the thread usage',
      state: 'loading',
      viewport: 'desktop',
      drawsNothing: 'the meter waits for the thread’s usage',
      fixtures: [],
    },
    {
      id: 'usage-error',
      label: 'The thread usage read failed',
      state: 'error',
      viewport: 'desktop',
      drawsNothing: 'usage that could not be read shows no meter',
      fixtures: [
        { operation: 'usage.watchThread', reply: { ok: false, error: 'UsageStoreError: database is locked' } },
        { operation: 'usage.threadTiming', reply: { ok: false, error: 'UsageStoreError: database is locked' } },
      ],
    },
    {
      id: 'usage-meter-populated',
      label: 'The meter line: turns and steps, then tokens, cache hit and cost',
      state: 'populated',
      viewport: 'desktop',
      fixtures: meterFixtures,
    },
    {
      id: 'usage-meter-stats',
      label: 'Thread statistics: LLM time, tool time, time to first token, tokens per second',
      state: 'populated',
      viewport: 'desktop',
      fixtures: meterFixtures,
    },
    {
      id: 'usage-meter-tokens',
      label: 'Token usage: the exact total, cache hit, the four buckets and the cost',
      state: 'populated',
      viewport: 'desktop',
      fixtures: meterFixtures,
    },
    {
      id: 'usage-meter-phone',
      label: 'Token usage on a phone',
      state: 'phone',
      viewport: 'phone',
      fixtures: meterFixtures,
    },
    {
      id: 'usage-chart-month',
      label: 'The Usage page over 30 days: a bar a day, and whole dates under them',
      state: 'populated',
      viewport: 'desktop',
      fixtures: chartFixtures(30),
    },
    {
      id: 'usage-chart-runs-loading',
      label: 'Usage while runs are loading',
      state: 'loading',
      viewport: 'desktop',
      fixtures: chartFixtures(1),
    },
    {
      id: 'usage-cache-card',
      label: 'The cache hit ratio over 30 days, one line per model, a gap where a model had too few calls',
      state: 'populated',
      viewport: 'desktop',
      fixtures: chartFixtures(30, true),
    },
    {
      id: 'usage-cache-card-phone',
      label: 'The cache hit ratio over 30 days on a phone, one line per model',
      state: 'phone',
      viewport: 'phone',
      fixtures: chartFixtures(30, true),
    },
    {
      id: 'usage-chart-year',
      label: 'The Usage page over a year on a phone: 365 bars that touch, and whole dates under them',
      state: 'phone',
      viewport: 'phone',
      fixtures: chartFixtures(365),
    },
    {
      id: 'usage-forecast',
      label: 'Per service: until when it lasts, its accounts as one pool of 100% each, and which to use now and next',
      state: 'populated',
      viewport: 'desktop',
      fixtures: forecastFixtures(severalAccounts),
    },
    {
      id: 'usage-forecast-single',
      label: 'One account of each service: no other can stand in when it runs out',
      state: 'populated',
      viewport: 'desktop',
      fixtures: forecastFixtures(singleAccounts),
    },
    {
      id: 'usage-forecast-phone',
      label: 'The quota forecast on a phone',
      state: 'phone',
      viewport: 'phone',
      fixtures: forecastFixtures(severalAccounts),
    },
  ],
})
