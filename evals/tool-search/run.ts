/**
 * `node --run tool-search:eval`: measures today's `tools.search` — BM25 over tool ids and descriptions — against the
 * fixed set of requests in `cases.ts`, over the whole catalog a default installation exposes. It prints a markdown
 * report: top-1 and top-5 hit rate, the prompt bytes the returned descriptors cost, the latency of each query and the
 * misses.
 *
 * It is a measurement, not a test: no model call, no tokens, and no assertion about a hit rate (a threshold here would
 * freeze a number nobody has a target for). What it does assert, before scoring anything, is that every id `cases.ts`
 * expects is in the catalog the kernel exposes: a renamed tool is an eval bug, and scoring against an id that no longer
 * exists would silently turn into a miss.
 *
 * The semantic variant is deliberately not built (plans/15-inspiration.md S3): the report states the hit rate a
 * semantic ranker has to beat and lists the requests it would have to fix. Kody's scorer is not copied (its root
 * license carries competing-use restrictions).
 *
 * The scratch kernel is the `local` profile — the built-ins a fresh installation boots, hot plugins off, no
 * configuration, no MCP server connected — so the catalog, and the numbers, are the ones a new user's agent sees. It
 * runs on a temporary home, so nothing here reads or writes the machine's own installation.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Kernel, type KernelShape } from '@maocode/kernel'
import { local } from '@maocode/runtime'
import { Clock, ConfigProvider, Console, Effect, FileSystem, Layer, Schema } from 'effect'
import { cases, type ToolSearchCase } from './cases.ts'

/** The `limit` a channel's progressive surface uses: rank 1 to 5 is what an agent is shown, so 5 is what is scored. */
const limit = 5

const ToolMatch = Schema.Struct({ operation: Schema.String, kind: Schema.String, description: Schema.String })
const SearchOutput = Schema.Struct({ tools: Schema.Array(ToolMatch), searched: Schema.Int })
const Listed = Schema.Struct({ tools: Schema.Array(Schema.Struct({ operation: Schema.String })) })

type Measurement = {
  readonly query: string
  readonly expect: ReadonlyArray<string>
  readonly note: string
  /** The ids returned, best first. */
  readonly returned: ReadonlyArray<string>
  /** 1-based position of the first expected tool; absent when none of them made the results. */
  readonly rank?: number
  readonly micros: number
  /** Bytes of the returned descriptors as they go into a prompt: what the search costs instead of the whole surface. */
  readonly bytes: number
}

class UnknownCaseExpectation extends Schema.TaggedError<UnknownCaseExpectation>()('UnknownCaseExpectation', {
  ids: Schema.Array(Schema.String),
  message: Schema.String,
  hint: Schema.String,
}) {}

/** A decoded wire value's size: the bytes a descriptor costs in a prompt. */
const bytesOf = (value: Schema.Json) => new TextEncoder().encode(JSON.stringify(value)).length

const measureOne = (kernel: KernelShape, one: ToolSearchCase) =>
  Effect.gen(function* () {
    const started = yield* Clock.monotonicTimeNanos
    const raw = yield* kernel.invokeEncoded('tools.search', { query: one.query, limit })
    const micros = Number((yield* Clock.monotonicTimeNanos) - started) / 1_000
    const { tools } = yield* Schema.decodeUnknownEffect(SearchOutput)(raw)
    const returned = tools.map(tool => tool.operation)
    const index = returned.findIndex(id => one.expect.includes(id))
    const measurement: Measurement = { query: one.query, expect: one.expect, note: one.note, returned, micros, bytes: bytesOf(tools) }
    // Absent, never undefined: a miss has no rank, and `rank: undefined` would still count as a property.
    if (index !== -1) return { ...measurement, rank: index + 1 }
    return measurement
  })

const mean = (values: ReadonlyArray<number>) => (values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length)
const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length === 0 ? 0 : sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}
const percentile = (values: ReadonlyArray<number>, share: number) => {
  const sorted = values.toSorted((left, right) => left - right)
  return sorted.length === 0 ? 0 : (sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] ?? 0)
}
const round = (value: number) => Math.round(value).toLocaleString('en-US')
const fixed = (value: number, digits = 1) => value.toFixed(digits)
const share = (part: number, whole: number) => `${((part / whole) * 100).toFixed(2)}%`

/** The markdown report: the numbers a semantic ranker has to beat, then every request, then the misses themselves. */
const report = (options: { readonly searched: number; readonly flatBytes: number; readonly measurements: ReadonlyArray<Measurement> }) => {
  const { measurements } = options
  const topOne = measurements.filter(measurement => measurement.rank === 1)
  const topFive = measurements.filter(measurement => measurement.rank !== undefined)
  const misses = measurements.filter(measurement => measurement.rank === undefined)
  const lower = topFive.filter(measurement => measurement.rank !== 1)
  const ranks = topFive.map(measurement => measurement.rank ?? limit)
  const micros = measurements.map(measurement => measurement.micros)
  const bytes = measurements.map(measurement => measurement.bytes)
  const per = (count: number) => `${count}/${measurements.length} (${Math.round((count / measurements.length) * 100)}%)`
  const rows = measurements.map((measurement, index) => {
    const ms = fixed(measurement.micros / 1_000, 2)
    const rank = measurement.rank === undefined ? 'miss' : `${measurement.rank}`
    return `| ${index + 1} | ${measurement.query} | ${rank} | ${ms} | ${round(measurement.bytes)} | ${measurement.expect.join(', ')} |`
  })
  const missRows = misses.map(
    measurement => `| ${measurement.query} | ${measurement.expect.join(', ')} | ${measurement.returned.join(', ')} | ${measurement.note} |`,
  )
  const lowerRows = lower.map(
    measurement =>
      `| ${measurement.query} | ${measurement.rank} | ${measurement.expect.join(', ')} | ${measurement.returned.slice(0, (measurement.rank ?? 1) - 1).join(', ')} |`,
  )
  return [
    `# tools.search: lexical ranking over the whole catalog`,
    '',
    `${measurements.length} requests from \`cases.ts\`, typed the way a person or an agent asks for a capability, scored against every tool a default installation exposes.`,
    '',
    '| | |',
    '| --- | --- |',
    `| exposed tools (\`tools.list\`) | ${round(options.searched)} |`,
    `| top-1 hit (the first result answers the request) | ${per(topOne.length)} |`,
    `| top-5 hit (one of the five answers it) | ${per(topFive.length)} |`,
    `| mean rank of the first hit | ${fixed(mean(ranks), 2)} |`,
    `| latency, ms: mean / median / p95 / max | ${fixed(mean(micros) / 1_000, 2)} / ${fixed(median(micros) / 1_000, 2)} / ${fixed(percentile(micros, 0.95) / 1_000, 2)} / ${fixed(Math.max(...micros) / 1_000, 2)} |`,
    `| bytes of the ${limit} returned descriptors: mean / max | ${round(mean(bytes))} / ${round(Math.max(...bytes))} |`,
    `| bytes of the flat surface, every tool with its input and output schema | ${round(options.flatBytes)} |`,
    `| one search as a share of the flat surface | ${share(mean(bytes), options.flatBytes)} |`,
    '',
    '## What a semantic ranker has to beat',
    '',
    `Lexical \`tools.search\` puts the right tool first for ${per(topOne.length)} of these requests and somewhere in the top ${limit} for ${per(topFive.length)}. A semantic ranker is only worth its index, its embedding latency and its storage if it beats ${per(topOne.length)} at rank 1 and ${per(topFive.length)} at rank ${limit} on this set, while staying inside ${round(mean(bytes))} bytes and ${fixed(median(micros) / 1_000, 2)} ms a query (median). The ${misses.length} misses below are the requests to fix first; a ranker that only wins the easy ones has not paid for itself.`,
    '',
    '## Every request',
    '',
    '| # | request | rank | ms | descriptor bytes | expects |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    `## Misses (no expected tool in the top ${limit})`,
    '',
    ...(misses.length === 0 ? ['None.'] : ['| request | expects | got | why it is hard |', '| --- | --- | --- | --- |', ...missRows]),
    '',
    '## Right tool, not first',
    '',
    ...(lower.length === 0 ? ['None.'] : ['| request | rank | expects | ranked above it |', '| --- | --- | --- | --- |', ...lowerRows]),
    '',
    '## Re-run',
    '',
    '```sh',
    'node --run tool-search:eval',
    '```',
    '',
    'No key and no model: the catalog, the ranking and the timings are local. Numbers move with the catalog, so compare runs made on the same checkout; `README.md` in this folder explains what it measures and what it does not.',
    '',
  ].join('\n')
}

const measure = Effect.gen(function* () {
  const kernel = yield* Kernel
  const listedRaw = yield* Schema.decodeUnknownEffect(Schema.Json)(yield* kernel.invokeEncoded('tools.list', {}))
  const listed = yield* Schema.decodeUnknownEffect(Listed)(listedRaw)
  const exposed = new Set(listed.tools.map(tool => tool.operation))
  const unknown = [...new Set(cases.flatMap(one => one.expect.filter(id => !exposed.has(id))))]
  if (unknown.length > 0)
    return yield* new UnknownCaseExpectation({
      ids: unknown,
      message: `cases.ts expects ${unknown.join(', ')}, which the catalog does not expose.`,
      hint: 'Fix the id in evals/tool-search/cases.ts (the tool was renamed or removed), then re-run: the eval scores against the catalog, not against a stale list.',
    })
  const measurements = yield* Effect.forEach(cases, one => measureOne(kernel, one))
  yield* Console.log(report({ searched: exposed.size, flatBytes: bytesOf(listedRaw), measurements }))
})

/** A scratch installation for the run: the catalog a fresh home bootstraps, removed when the run ends. */
const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectory({ prefix: 'maocode-tool-search-' })
  const runtime = local({ project: null, pluginLoad: 'off' }).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))),
  )
  // The scratch home goes away with the run; a failed removal must not turn a finished measurement red.
  const clean = fs.remove(home, { recursive: true, force: true }).pipe(Effect.catchCause(() => Effect.void))
  return yield* measure.pipe(Effect.provide(runtime), Effect.ensuring(clean))
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
