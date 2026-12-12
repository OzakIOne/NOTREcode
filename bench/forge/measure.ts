import { testOwnerEnv } from '@maocode/host'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Duration, Effect, FileSystem, Option, Path, Schema, Stream, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Host } from '../../packages/host/src/index.ts'

const Measured = Schema.Struct({ value: Schema.Number })
const HyperfineReport = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      command: Schema.String,
      measurements: Schema.Array(
        Schema.Struct({
          time_wall_clock: Measured,
          time_cpu: Measured,
          memory_peak_resident: Schema.optional(Measured),
          instructions: Schema.optional(Measured),
          exit_code: Schema.Number,
        }),
      ),
    }),
  ),
})
const decodeHyperfine = Schema.decodeUnknownEffect(Schema.fromJsonString(HyperfineReport))
const ProfileArtifact = Schema.Struct({ sourceCommit: Schema.String, buildDurationMs: Schema.Number, resolvedPluginIds: Schema.Array(Schema.String) })
const decodeProfileArtifact = Schema.decodeUnknownEffect(Schema.fromJsonString(ProfileArtifact))
const ordered = (values: ReadonlyArray<number>) => values.toSorted((left, right) => left - right)
const quantile = (values: ReadonlyArray<number>, fraction: number) => {
  const sorted = ordered(values)
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? Number.NaN
}
const median = (values: ReadonlyArray<number>) => {
  const sorted = ordered(values)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length === 0) return Number.NaN
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? Number.NaN)
}
const round = (value: number) => Math.round(value * 10) / 10
const word = (value: string) => (/[\s'"\\]/u.test(value) ? `'${value.replaceAll("'", "'\\''")}'` : value)

interface Variant {
  readonly name: string
  readonly bundle: string
  readonly compileCache?: string
}

interface ProcessEnvironment {
  readonly NOTRECODE_HOME: string
  readonly NOTRECODE_PROJECT: string
  readonly NOTRECODE_PROFILE: string
  readonly NODE_NO_WARNINGS: string
  readonly NOTRECODE_SECRET_BENCH_TOKEN?: string
  NODE_COMPILE_CACHE?: string
}

interface TimingResult {
  readonly workload: string
  readonly variant: string
  readonly runs: number
  readonly medianMs: number
  readonly p95Ms: number
  readonly cpuMedianMs: number
  readonly peakRssMedianMiB: number
  readonly instructionsMedianM: number
  readonly exitCodes: ReadonlyArray<number>
  readonly hyperfine: Schema.Schema.Type<typeof HyperfineReport>['results'][number]
}

interface ServeSample {
  readonly readyMs: number
  readonly idleRssMiB: number
  readonly footprintOutput: string
  readonly port: string
}

interface ServeMeasurement {
  readonly workload: 'serve-idle-rss'
  readonly variant: string
  readonly runs: number
  readonly settleMs: number
  readonly idleRssMedianMiB: number
  readonly idleRssMinMiB: number
  readonly idleRssMaxMiB: number
  readonly readyMedianMs: number
  readonly samples: ReadonlyArray<ServeSample>
}

const workloads = [
  { id: 'cold-start', args: ['status', '--json'] },
  { id: 'help', args: ['--help'] },
  { id: 'threads-list', args: ['threads', 'list', '--json'] },
] as const

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const node = host.execPath
  const argv = yield* (yield* Stdio.Stdio).args
  const flag = (name: string, fallback: string) => {
    const index = argv.indexOf(name)
    return index < 0 ? fallback : (argv[index + 1] ?? fallback)
  }
  const runs = Number(flag('--runs', '10'))
  const warmup = Number(flag('--warmup', '3'))
  const settleMs = Number(flag('--settle-ms', '3000'))
  const profile = flag('--profile', 'minimal')
  if (!Number.isInteger(runs) || runs < 2) return yield* Effect.die(new Error('--runs must be an integer of at least 2'))
  if (!Number.isInteger(warmup) || warmup < 0) return yield* Effect.die(new Error('--warmup must be a nonnegative integer'))
  const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const repo = path.resolve(here, '../..')
  const work = path.resolve(flag('--work-dir', `/tmp/mao-forge-2026-11-28/work-${Date.now()}`))
  const home = path.join(work, 'home')
  const serveHome = path.join(work, 'serve-home')
  const project = path.join(work, 'project')
  const compileCache = path.join(work, 'compile-cache')
  const baseline = path.resolve(flag('--dist', '/tmp/mao-forge-2026-11-28/baseline'))
  const profileDist = path.resolve(flag('--profile-dist', '/tmp/mao-forge-profile-minimal'))
  const output = path.resolve(flag('--output', path.join(here, 'results', 'forge-2026-11-28.json')))
  const hyperfine = flag('--hyperfine', 'hyperfine')
  for (const bundle of [baseline, profileDist]) {
    if (!(yield* fs.exists(path.join(bundle, 'mao.mjs')))) return yield* Effect.die(new Error(`missing ${bundle}/mao.mjs`))
  }
  const sourceCommit = (yield* fs.readFileString(path.join(baseline, '.source-commit'))).trim()
  const profileArtifact = yield* fs.readFileString(path.join(profileDist, 'forge-profile.json')).pipe(Effect.flatMap(decodeProfileArtifact))
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(serveHome, { recursive: true })
  yield* fs.makeDirectory(project, { recursive: true })
  yield* fs.makeDirectory(compileCache, { recursive: true })
  yield* fs.writeFileString(
    path.join(serveHome, 'config.json'),
    JSON.stringify({ server: { tokens: [{ token: 'secret:BENCH_TOKEN', participant: { id: 'forge-bench', kind: 'human' } }] } }),
  )
  yield* fs.makeDirectory(path.dirname(output), { recursive: true })

  const safeString = (command: ReadonlyArray<string>, cwd = repo) =>
    spawner.string(ChildProcess.make(command[0] ?? '', command.slice(1), { cwd })).pipe(
      Effect.map(text => text.trim()),
      Effect.catch(() => Effect.succeed('unavailable')),
    )
  const uptime = () => safeString(['/usr/bin/uptime'])
  const machine = {
    cpu: yield* safeString(['sysctl', '-n', 'machdep.cpu.brand_string']),
    cores: yield* safeString(['sysctl', '-n', 'hw.ncpu']),
    node: yield* safeString([node, '--version']),
    bun: yield* safeString(['bun', '--version']),
    hyperfine: yield* safeString([hyperfine, '--version']),
    jjChangeId: yield* safeString(['jj', 'log', '-r', '@', '--no-graph', '-T', 'change_id.short()']),
  }
  const baseEnv = {
    NOTRECODE_HOME: home,
    NOTRECODE_PROJECT: project,
    NOTRECODE_PROFILE: profile,
    NODE_NO_WARNINGS: '1',
  }
  const serveEnv = { ...baseEnv, NOTRECODE_HOME: serveHome, NOTRECODE_SECRET_BENCH_TOKEN: 'forge-benchmark-only' }
  const variants: ReadonlyArray<Variant> = [
    { name: 'baseline-no-cache', bundle: path.join(baseline, 'mao.mjs') },
    { name: 'baseline-compile-cache', bundle: path.join(baseline, 'mao.mjs'), compileCache },
    { name: `profile-${profile}-no-cache`, bundle: path.join(profileDist, 'mao.mjs') },
  ]
  const envFor = (base: ProcessEnvironment, variant: Variant) => {
    const env: ProcessEnvironment = { ...base }
    if (variant.compileCache !== undefined) env.NODE_COMPILE_CACHE = variant.compileCache
    return env
  }
  const command = (variant: Variant, args: ReadonlyArray<string>) =>
    ['/usr/bin/env', ...Object.entries(envFor(baseEnv, variant)).map(([key, value]) => `${key}=${value}`), node, variant.bundle, ...args].map(word).join(' ')
  const exitOk = (name: string, code: number | string) => (Number(code) === 0 ? Effect.void : Effect.die(new Error(`${name} exited ${code}`)))

  const status = yield* spawner.exitCode(
    ChildProcess.make(node, [path.join(baseline, 'mao.mjs'), 'threads', 'new', 'forge benchmark'], {
      cwd: project,
      env: baseEnv,
      extendEnv: true,
      stdout: 'ignore',
      stderr: 'ignore',
    }),
  )
  yield* exitOk('seed thread', status)
  const manifestCode = yield* spawner.exitCode(
    ChildProcess.make(node, [path.join(baseline, 'mao.mjs'), 'threads', 'list', '--json'], {
      cwd: project,
      env: baseEnv,
      extendEnv: true,
      stdout: 'ignore',
      stderr: 'ignore',
    }),
  )
  yield* exitOk('prime thread manifest', manifestCode)

  const primeServe = (variant: Variant) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(node, [variant.bundle, 'serve', '--host', '127.0.0.1', '--port', '0'], {
            cwd: project,
            env: { ...envFor(serveEnv, variant), ...(yield* testOwnerEnv) },
            extendEnv: true,
          }),
        )
        yield* Effect.addFinalizer(() => Effect.ignore(handle.kill({ killSignal: 'SIGTERM' })))
        yield* Effect.forkScoped(Stream.runDrain(handle.stderr))
        const ready = yield* handle.stdout.pipe(
          Stream.decodeText,
          Stream.splitLines,
          Stream.filter(line => /^https?:\/\//u.test(line.trim())),
          Stream.runHead,
          Effect.timeout(Duration.minutes(2)),
        )
        if (Option.isNone(ready)) return yield* Effect.die(new Error(`${variant.name} did not start a server while priming`))
      }),
    )
  yield* primeServe(variants[0] ?? { name: 'baseline-no-cache', bundle: '' })

  const before = yield* uptime()
  const timing: Array<TimingResult> = []
  for (const workload of workloads) {
    const exportPath = path.join(work, `hyperfine-${workload.id}.json`)
    const results = yield* spawner.exitCode(
      ChildProcess.make(
        hyperfine,
        [
          '-N',
          '--warmup',
          String(warmup),
          '--runs',
          String(runs),
          '--export-json',
          exportPath,
          ...variants.flatMap(variant => ['-n', variant.name, command(variant, workload.args)]),
        ],
        { cwd: project, stdout: 'inherit', stderr: 'inherit' },
      ),
    )
    yield* exitOk(`hyperfine ${workload.id}`, results)
    const raw = yield* fs.readFileString(exportPath).pipe(Effect.flatMap(decodeHyperfine))
    if (raw.results.length !== variants.length) return yield* Effect.die(new Error(`${workload.id} did not report all benchmark variants`))
    for (const [index, result] of raw.results.entries()) {
      const variant = variants[index]
      if (variant === undefined) return yield* Effect.die(new Error(`${workload.id} result did not map to a variant`))
      const exits = result.measurements.map(sample => sample.exit_code)
      if (exits.some(code => code !== 0)) return yield* Effect.die(new Error(`${workload.id} ${variant.name} had failed exits: ${exits.join(', ')}`))
      const wall = result.measurements.map(sample => sample.time_wall_clock.value * 1000)
      const cpu = result.measurements.map(sample => sample.time_cpu.value * 1000)
      const rss = result.measurements.flatMap(sample => (sample.memory_peak_resident === undefined ? [] : [sample.memory_peak_resident.value / 2 ** 20]))
      const instructions = result.measurements.flatMap(sample => (sample.instructions === undefined ? [] : [sample.instructions.value / 1e6]))
      timing.push({
        workload: workload.id,
        variant: variant.name,
        runs: wall.length,
        medianMs: round(median(wall)),
        p95Ms: round(quantile(wall, 0.95)),
        cpuMedianMs: round(median(cpu)),
        peakRssMedianMiB: round(median(rss)),
        instructionsMedianM: round(median(instructions)),
        exitCodes: exits,
        hyperfine: result,
      })
    }
  }

  const idleServe = (variant: Variant) =>
    Effect.scoped(
      Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis
        const handle = yield* spawner.spawn(
          ChildProcess.make(node, [variant.bundle, 'serve', '--host', '127.0.0.1', '--port', '0'], {
            cwd: project,
            env: { ...envFor(serveEnv, variant), ...(yield* testOwnerEnv) },
            extendEnv: true,
          }),
        )
        yield* Effect.addFinalizer(() => Effect.ignore(handle.kill({ killSignal: 'SIGTERM' })))
        yield* Effect.forkScoped(Stream.runDrain(handle.stderr))
        const ready = yield* handle.stdout.pipe(
          Stream.decodeText,
          Stream.splitLines,
          Stream.filter(line => /^https?:\/\//u.test(line.trim())),
          Stream.runHead,
          Effect.timeout(Duration.minutes(2)),
        )
        if (Option.isNone(ready)) return yield* Effect.die(new Error(`${variant.name} exited before serving`))
        const url = ready.value.trim()
        yield* Effect.sleep(Duration.millis(settleMs))
        const rss = yield* spawner.string(ChildProcess.make('ps', ['-o', 'rss=', '-p', String(handle.pid)]))
        const footprint = yield* spawner.string(ChildProcess.make('footprint', ['-p', String(handle.pid)]))
        const readyMs = (yield* Clock.currentTimeMillis) - started
        return {
          readyMs,
          idleRssMiB: Number(rss.trim()) / 1024,
          footprintOutput: footprint.trim(),
          port: new URL(url).port,
        }
      }),
    )
  const serveSamples: Array<ServeMeasurement> = []
  for (const variant of variants) {
    const samples = yield* Effect.forEach(Array.from({ length: runs }), () => idleServe(variant))
    const rss = samples.map(sample => sample.idleRssMiB)
    const ready = samples.map(sample => sample.readyMs)
    serveSamples.push({
      workload: 'serve-idle-rss',
      variant: variant.name,
      runs,
      settleMs,
      idleRssMedianMiB: round(median(rss)),
      idleRssMinMiB: round(ordered(rss)[0] ?? Number.NaN),
      idleRssMaxMiB: round(ordered(rss)[rss.length - 1] ?? Number.NaN),
      readyMedianMs: round(median(ready)),
      samples,
    })
  }
  const after = yield* uptime()
  const sizes = yield* Effect.forEach(variants, variant =>
    Effect.gen(function* () {
      const bundleDir = path.dirname(variant.bundle)
      const entries = yield* fs.readDirectory(bundleDir, { recursive: true })
      const files = yield* Effect.forEach(entries, entry =>
        fs.stat(path.join(bundleDir, entry)).pipe(Effect.map(info => (info.type === 'File' ? Number(info.size) : 0))),
      )
      return { variant: variant.name, artifactBytes: files.reduce((sum, value) => sum + value, 0) }
    }),
  )
  const result = {
    measuredAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    environment: {
      ...machine,
      sourceCommit,
      uptimeBefore: before,
      uptimeAfter: after,
      platform: host.platform,
      arch: host.arch,
    },
    setup: {
      profile,
      home,
      project,
      seedThread: 'forge benchmark',
      manifestPrimed: true,
      scratchHomeIsolated: true,
      runs,
      warmup,
      serveSettleMs: settleMs,
      workloads: workloads.map(workload => workload.id).concat('serve-idle-rss'),
      baseline,
      profileDist,
      variants: variants.map(variant => ({ name: variant.name, bundle: variant.bundle, compileCache: variant.compileCache ?? null })),
      artifactSizes: sizes,
      profileBuildDurationMs: profileArtifact.buildDurationMs,
      profileResolvedPluginCount: profileArtifact.resolvedPluginIds.length,
      measurementNote:
        'Cold start means a fresh Node process with a warm OS file cache and a primed isolated profile/home; no OS page-cache flush was attempted.',
    },
    timing,
    serve: serveSamples,
  }
  yield* fs.writeFileString(output, `${JSON.stringify(result, null, 2)}\n`)
  yield* Console.log(`JSON result: ${output}`)
  yield* Console.log(`load before: ${before}`)
  yield* Console.log(`load after: ${after}`)
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

await Effect.runPromise(program)
