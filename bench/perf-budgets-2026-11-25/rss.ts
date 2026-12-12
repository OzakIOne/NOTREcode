/**
 * Memory of the shipped CLI, the way the budget in plans/03-harness.md "Performance budgets" reads it:
 *
 *   node bench/perf-budgets-2026-11-25/rss.ts [runs=5]
 *
 * 1. `one-shot`: the peak memory of `mao --version` (no runtime boot) and `mao threads list --json` (booting the plugin
 *    host), read from `/usr/bin/time -l`'s "maximum resident set size" and "peak memory footprint".
 * 2. `idle`: a booted `mao --profile minimal repl` waiting on stdin. Boot work continues after the prompt is printed
 *    (RSS grew between 1 s and 10 s after it, measured 2026-11-25), so the sample is taken at prompt + 3 s, reading both
 *    `ps -o rss=` and `footprint -p`; the stdin pipe stays open so the REPL does not treat input as ended.
 *
 * `phys_footprint` ("Footprint" in Activity Monitor, "Memory" in the macOS UI) is the budget metric on macOS: RSS counts
 * mapped binary pages and swings with memory compression (one build measured 62–179 MB across 5 samples), while the
 * footprint stayed within ±3 MB. RSS is still recorded, because it is what the retired startup spike compared.
 *
 * Variants: the bundle runs the way its shebang does (`node --max-semi-space-size=2`, the V8 young-generation cap that
 * takes idle footprint from 144–148 MB to 83–85), the same bundle with Node's default flags for comparison, and the Bun
 * bytecode binary. `MAO_PERF_NODE_FLAGS` appends V8 flags to the shebang's line, so one invocation compares a candidate
 * flag with the shipped one; that row carries no budget, since only the shipped line has one.
 *
 *   MAO_PERF_NODE_FLAGS=--optimize-for-size node bench/perf-budgets-2026-11-25/rss.ts 20
 *
 * Appends JSON lines to `results/rss.jsonl`.
 *
 * The artifacts are built by `node apps/cli/build.ts --out-dir /tmp/mao-perf-budgets-2026-11-25/dist` and live outside
 * the repo.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Host } from '../../packages/host/src/index.ts'

const ordered = (values: ReadonlyArray<number>) => values.toSorted((left, right) => left - right)
const medianOf = (values: ReadonlyArray<number>) => {
  const sorted = ordered(values)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length === 0 ? Number.NaN : sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? Number.NaN)
}
const round = (value: number) => Math.round(value * 10) / 10
const stats = (values: ReadonlyArray<number>) => ({
  medianMb: round(medianOf(values)),
  minMb: round(ordered(values)[0] ?? Number.NaN),
  maxMb: round(ordered(values)[values.length - 1] ?? Number.NaN),
  samplesMb: values.map(value => round(value)),
})

type Sample = { readonly footprintMb: number; readonly rssMb: number }

const footprintStats = (samples: ReadonlyArray<Sample>) => stats(samples.map(sample => sample.footprintMb))
const rssStats = (samples: ReadonlyArray<Sample>) => stats(samples.map(sample => sample.rssMb))

/** plans/03-harness.md "Performance budgets": the footprint ceilings, by runtime, that each run is checked against. */
interface FootprintBudget {
  readonly idleMb: number
  readonly versionMb: number
  readonly threadsListMb: number
}

interface Variant {
  readonly name: string
  readonly command: ReadonlyArray<string>
  /** Absent for the default-flags comparison run, which exists to show what the cap is worth and is not gated. */
  readonly budget?: FootprintBudget
}

/** `time -l` reports `peak memory footprint` in bytes; `footprint -p` reports `phys_footprint:` in KB or MB. */
const footprintOf = (text: string) => {
  const peak = /(\d+)\s+peak memory footprint/u.exec(text)
  if (peak !== null) return Number(peak[1]) / 2 ** 20
  const auxiliary = /phys_footprint:\s+([\d.]+)\s+(KB|MB|GB)/u.exec(text)
  if (auxiliary === null) return Number.NaN
  const scale = auxiliary[2] === 'GB' ? 2 ** 10 : auxiliary[2] === 'MB' ? 1 : 1 / 1024
  return Number(auxiliary[1]) * scale
}

const verdict = (measured: number, budget: number | undefined) =>
  budget === undefined ? 'n/a' : measured < budget ? `PASS (< ${budget})` : `FAIL (>= ${budget})`

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const node = (yield* Host).execPath
  const runs = Number(globalThis.process?.argv[2] ?? '5')
  const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const work = '/tmp/mao-perf-budgets-2026-11-25/work'
  const dist = path.resolve(globalThis.process?.env?.MAO_PERF_DIST ?? '/tmp/mao-perf-budgets-2026-11-25/dist')
  const bundle = path.join(dist, 'mao.mjs')
  const binary = path.join(dist, 'mao-bun-bytecode')
  const home = path.join(work, 'rss-home')
  const project = path.join(work, 'rss-project')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(project, { recursive: true })
  const env = { NOTRECODE_HOME: home, NOTRECODE_PROJECT: project, NODE_NO_WARNINGS: '1' }
  const machine = {
    cpu: yield* spawner.string(ChildProcess.make('sysctl', ['-n', 'machdep.cpu.brand_string'])).pipe(Effect.map(text => text.trim())),
    cores: yield* spawner.string(ChildProcess.make('sysctl', ['-n', 'hw.ncpu'])).pipe(Effect.map(text => text.trim())),
    node: globalThis.process?.version ?? 'unavailable',
  }
  const results = path.join(here, 'results', 'rss.jsonl')
  yield* fs.makeDirectory(path.dirname(results), { recursive: true })
  const record = (entry: Readonly<Record<string, string | number | boolean | ReadonlyArray<number>>>) =>
    Effect.gen(function* () {
      const line = JSON.stringify({ at: new Date(yield* Clock.currentTimeMillis).toISOString(), machine, ...entry })
      yield* Console.log(line)
      yield* fs.writeFileString(results, `${line}\n`, { flag: 'a' })
    })

  // `MAO_PERF_NODE_FLAGS` adds flags after the shebang's own, so one invocation compares a candidate with the shipped
  // line. A run with extra flags names them and carries no budget: the ceilings belong to what ships.
  const extraFlags = (globalThis.process?.env?.MAO_PERF_NODE_FLAGS ?? '').split(/\s+/u).filter(word => word !== '')
  const shippedFlags = ['--max-semi-space-size=2', ...extraFlags]
  const variants: ReadonlyArray<Variant> = [
    {
      name: `node (${shippedFlags.join(' ')})`,
      command: [node, ...shippedFlags, bundle],
      ...(extraFlags.length === 0 ? { budget: { idleMb: 80, versionMb: 45, threadsListMb: 65 } } : {}),
    },
    { name: 'node (default flags)', command: [node, bundle] },
    { name: 'bun bytecode binary', command: [binary], budget: { idleMb: 115, versionMb: 70, threadsListMb: 90 } },
  ]

  // Peak memory of a one-shot command: macOS `time -l -o <file>` writes its report (maximum resident set size and peak
  // memory footprint) to a file, since the report goes to stderr and a child's streams are captured separately.
  const peak = (command: ReadonlyArray<string>, args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const report = path.join(work, `time-report-${globalThis.crypto.randomUUID()}.txt`)
      yield* spawner.exitCode(
        ChildProcess.make('/usr/bin/time', ['-l', '-o', report, ...command, ...args], { env, extendEnv: true, stdout: 'ignore', stderr: 'ignore' }),
      )
      const text = yield* fs.readFileString(report)
      yield* fs.remove(report)
      const rss = Number(/(\d+)\s+maximum resident set size/u.exec(text)?.[1] ?? Number.NaN) / 2 ** 20
      return { footprintMb: footprintOf(text), rssMb: rss }
    })
  const oneShots: ReadonlyArray<{ readonly name: string; readonly args: ReadonlyArray<string>; readonly budget: 'versionMb' | 'threadsListMb' }> = [
    { name: '--version', args: ['--version'], budget: 'versionMb' },
    { name: 'threads list --json', args: ['threads', 'list', '--json'], budget: 'threadsListMb' },
  ]
  const verdicts: Array<string> = []
  for (const oneShot of oneShots) {
    for (const variant of variants) {
      const samples = yield* Effect.forEach(Array.from({ length: runs }), () => peak(variant.command, oneShot.args))
      const footprint = footprintStats(samples)
      const rss = rssStats(samples)
      const budget = variant.budget === undefined ? undefined : variant.budget[oneShot.budget]
      verdicts.push(`mao ${oneShot.name} · ${variant.name}: footprint ${footprint.medianMb} MB → ${verdict(footprint.medianMb, budget)}`)
      yield* record({
        entry: `mao ${oneShot.name} (one-shot, time -l)`,
        variant: variant.name,
        runs,
        footprintMb: footprint.medianMb,
        footprintMinMb: footprint.minMb,
        footprintMaxMb: footprint.maxMb,
        footprintSamplesMb: footprint.samplesMb,
        peakRssMb: rss.medianMb,
        peakRssSamplesMb: rss.samplesMb,
        budgetMb: budget ?? null,
      })
    }
  }

  // Idle memory of a long-lived minimal-profile process: spawn, wait for the prompt, sleep 3 s, read RSS and footprint,
  // stop only this pid. The REPL treats SIGTERM as an interrupt, so the sample is stopped with SIGKILL.
  const idle = (command: ReadonlyArray<string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(command[0] ?? '', [...command.slice(1), '--profile', 'minimal', 'repl'], { env, extendEnv: true, stdin: 'pipe', stdout: 'ignore' }),
        )
        yield* Effect.addFinalizer(() => Effect.ignore(handle.kill({ killSignal: 'SIGKILL' })))
        // The REPL prints its banner and `mao › ` prompt on stderr once it is booted: that is the idle signal, not a sleep.
        // The prompt is written without a trailing newline, so match the stream's text chunks, not split lines.
        const ready = yield* handle.stderr.pipe(
          Stream.decodeText(),
          Stream.takeUntil(text => text.includes('mao ›') || text.includes('maocode REPL')),
          Stream.runDrain,
          Effect.timeoutOption('60 seconds'),
        )
        if (Option.isNone(ready)) return yield* Effect.die(new Error(`${command[0]} never reached the REPL prompt`))
        // Boot work keeps running after the prompt (RSS grew 1 s → 10 s), so the idle sample waits it out.
        yield* Effect.sleep('3 seconds')
        const pid = String(handle.pid)
        const rss = yield* spawner.string(ChildProcess.make('ps', ['-o', 'rss=', '-p', pid]))
        const report = yield* spawner.string(ChildProcess.make('footprint', ['-p', pid]))
        return { rssMb: Number(rss.trim()) / 1024, footprintMb: footprintOf(report) }
      }),
    )
  for (const variant of variants) {
    const samples = yield* Effect.forEach(Array.from({ length: runs }), () => idle(variant.command))
    const footprint = footprintStats(samples)
    const rss = rssStats(samples)
    const budget = variant.budget?.idleMb
    verdicts.push(`mao --profile minimal repl idle · ${variant.name}: footprint ${footprint.medianMb} MB → ${verdict(footprint.medianMb, budget)}`)
    yield* record({
      entry: 'mao --profile minimal repl idle memory (prompt + 3 s)',
      variant: variant.name,
      runs,
      footprintMb: footprint.medianMb,
      footprintMinMb: footprint.minMb,
      footprintMaxMb: footprint.maxMb,
      footprintSamplesMb: footprint.samplesMb,
      rssMb: rss.medianMb,
      rssSamplesMb: rss.samplesMb,
      budgetMb: budget ?? null,
    })
  }

  const uptime = yield* spawner.string(ChildProcess.make('uptime', []))
  yield* Console.log(`dist ${dist} · ${runs} runs each · ${machine.cpu} · load${uptime.trim()}`)
  for (const line of verdicts) yield* Console.log(line)
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

await Effect.runPromise(program)
