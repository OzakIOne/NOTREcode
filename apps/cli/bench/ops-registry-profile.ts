/**
 * Where the registry commands spend their samples, and what the contract-only kernel build behind them costs.
 *
 * `apps/cli/src/commands/ops.ts` builds `makeKernel([contractsPlugin])` only to read the contract table: `ops list` and
 * `ops describe` never open SQLite, a provider or a tool. This bench answers whether that narrow build is worth a future
 * change, by profiling the three registry commands apart on a production Node bundle:
 *
 *     node apps/cli/build.ts --no-binaries --no-web --out-dir /tmp/k7/dist
 *     node apps/cli/bench/ops-registry-profile.ts /tmp/k7/dist/mao.mjs [runs]
 *     node apps/cli/bench/ops-registry-profile.ts --count [passes]
 *
 * Each workload is sampled twice: **traced** runs carry `--cpu-prof` and own every attributed microsecond, **untraced**
 * runs go beside them so the profiler's own cost stays visible instead of being averaged into the answer. A run is only
 * measured once its child exited 0 and its stdout decoded: a timeout, a crash or a changed JSON shape is reported as such,
 * never as timing. This bench asserts nothing about wall time; it prints sample counts and the deltas V8 recorded.
 *
 * `--count` builds the same `contractsPlugin` kernel in this process, one pass at a time, and counts the rows it registers:
 * a benchmark-only pass, never a patch to the CLI.
 *
 * Numbers and the decision: `apps/cli/bench/ops-registry-profile.md`.
 */
import { makeKernel } from '@maocode/kernel'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** One frame of a V8 CPU profile sample: `url` is `''` for a V8 pseudo-frame or a Node builtin with no script. */
export interface CallFrame {
  readonly functionName: string
  readonly url: string
  readonly lineNumber: number
}

interface ProfileNode {
  readonly id: number
  readonly callFrame: CallFrame
}

/**
 * The part of a `.cpuprofile` this bench reads. `samples[i]` names the node the sampler caught at that instant and
 * `timeDeltas[i]` is how long that instant lasted, in microseconds, so the two arrays are one list of observations.
 */
export interface CpuProfile {
  readonly nodes: ReadonlyArray<ProfileNode>
  readonly samples: ReadonlyArray<number>
  readonly timeDeltas: ReadonlyArray<number>
}

/** What one sample's frame is evidence of. `unassigned` is the sampler catching nothing of ours. */
export type Bucket = 'registry' | 'module-load' | 'runtime' | 'other' | 'unassigned'

interface Share {
  readonly samples: number
  readonly micros: number
}

interface NodeShare extends Share {
  readonly id: number
  readonly functionName: string
  readonly url: string
  readonly bucket: Bucket
}

export interface Attribution {
  /** Samples the profile holds: one per observation, repeated across a node that stayed on top. */
  readonly samples: number
  /** Nodes the profile declares. Idle and collector frames are nodes too, so this is never a work count. */
  readonly nodes: number
  /** Declared nodes that own at least one sample: the unique side of the same observations. */
  readonly nodesWithSamples: number
  readonly totalMicros: number
  readonly shares: Readonly<Record<Bucket, Share>>
  /** Declared nodes that owned a sample, most microseconds first. */
  readonly hottest: ReadonlyArray<NodeShare>
}

/** V8's own frames: the sampler caught no JavaScript of ours, or the collector. */
const v8Frames = new Set(['(root)', '(idle)', '(program)', '(garbage collector)', '(wait)'])

/**
 * Frames that load code instead of running the command: V8 compiling a module, Node resolving, reading or linking one.
 * A source run compiles every `.ts` module it imports here; a bundle pays this once per chunk.
 */
const moduleLoadFrames = new Set([
  'compileSourceTextModule',
  'compileFunction',
  'compileForInternalLoader',
  'compileCache',
  'wrapModuleLoad',
  'link',
  'internalModuleStat',
  'readPackageJSON',
  'deserializePackageJSON',
  'getPackageScopeConfig',
  'getPackageScopeForPath',
  'resolveSync',
])
const moduleLoadUrl = /^node:internal\/(?:modules|bootstrap\/realm)\b/u

/**
 * The contract table itself: `apps/cli/src/contracts.ts` and the kernel that arranges its plugins in a source run, and the
 * chunks a production bundle names after them. Everything else a bundle loads is a dependency, not the registry.
 */
const registryUrl = /\/apps\/cli\/src\/registry\b|\/packages\/kernel\/src\//u
const registryChunk = /\/chunks\/(?:contracts|kernel|registry)-/u

/**
 * One frame's bucket. A bundle minifies function names, so a bundle's only signal is the chunk name a frame lives in;
 * an empty `url` with a named function is a Node builtin frame (a syscall wrapper), which is runtime work, not silence.
 */
export const classify = (frame: CallFrame): Bucket => {
  if (v8Frames.has(frame.functionName)) return 'unassigned'
  if (moduleLoadFrames.has(frame.functionName) || moduleLoadUrl.test(frame.url)) return 'module-load'
  if (registryUrl.test(frame.url) || registryChunk.test(frame.url)) return 'registry'
  if (frame.url === '' || frame.url.startsWith('node:') || frame.url.startsWith('wasm:')) return 'runtime'
  return 'other'
}

const emptyShare = (): Share => ({ samples: 0, micros: 0 })

/**
 * Attributes every sample to its frame's bucket and to the node that owned it.
 *
 * The loop walks **samples**, not nodes: a node the sampler caught three times owns three deltas, and `samples` is the
 * observation count, not the size of the profile. A sample whose id the profile does not declare is unassigned: it belongs
 * to nothing this bench can name.
 */
export const attributeProfile = (profile: CpuProfile): Attribution => {
  const declared = new Map(profile.nodes.map(node => [node.id, node]))
  const shares: Record<Bucket, Share> = {
    registry: emptyShare(),
    'module-load': emptyShare(),
    runtime: emptyShare(),
    other: emptyShare(),
    unassigned: emptyShare(),
  }
  const perNode = new Map<number, Share>()
  let totalMicros = 0
  for (const [index, id] of profile.samples.entries()) {
    const micros = profile.timeDeltas[index] ?? 0
    totalMicros += micros
    const node = declared.get(id)
    const bucket = node === undefined ? 'unassigned' : classify(node.callFrame)
    const share = shares[bucket]
    shares[bucket] = { samples: share.samples + 1, micros: share.micros + micros }
    if (node === undefined) continue
    const owned = perNode.get(id) ?? emptyShare()
    perNode.set(id, { samples: owned.samples + 1, micros: owned.micros + micros })
  }
  const hottest: Array<NodeShare> = []
  for (const [id, owned] of perNode) {
    const node = declared.get(id)
    if (node === undefined) continue
    hottest.push({
      id,
      functionName: node.callFrame.functionName,
      url: node.callFrame.url,
      bucket: classify(node.callFrame),
      samples: owned.samples,
      micros: owned.micros,
    })
  }
  return {
    samples: profile.samples.length,
    nodes: profile.nodes.length,
    nodesWithSamples: perNode.size,
    totalMicros,
    shares,
    hottest: hottest.sort((left, right) => right.micros - left.micros || left.id - right.id),
  }
}

/** The fields of a `.cpuprofile` this bench reads, decoded at the boundary: a profile Node writes is external data. */
const profileSchema = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      callFrame: Schema.Struct({ functionName: Schema.String, url: Schema.String, lineNumber: Schema.Number }),
    }),
  ),
  samples: Schema.Array(Schema.Number),
  timeDeltas: Schema.Array(Schema.Number),
})

const decodeProfile = (json: string): CpuProfile => Schema.decodeUnknownSync(profileSchema)(JSON.parse(json))

/** One command this bench profiles: its argv, and the row count its stdout must decode to before timing is read. */
interface Workload {
  readonly name: string
  readonly args: ReadonlyArray<string>
  readonly rows: (stdout: string) => number
}

const contractRows = Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String }))
const describedContract = Schema.Struct({ id: Schema.String, kind: Schema.String, input: Schema.Unknown })
const liveRows = Schema.Struct({
  generation: Schema.Number,
  operations: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })),
})

const workloads: ReadonlyArray<Workload> = [
  {
    name: 'ops list --json',
    args: ['ops', 'list', '--json'],
    rows: stdout => Schema.decodeUnknownSync(contractRows)(JSON.parse(stdout)).length,
  },
  {
    name: 'ops describe threads.list --json',
    args: ['ops', 'describe', 'threads.list', '--json'],
    rows: stdout => (Schema.decodeUnknownSync(describedContract)(JSON.parse(stdout)).id === 'threads.list' ? 1 : 0),
  },
  {
    name: 'operations list --json',
    args: ['operations', 'list', '--json'],
    rows: stdout => Schema.decodeUnknownSync(liveRows)(JSON.parse(stdout)).operations.length,
  },
]

const median = (values: ReadonlyArray<number>): number => {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN
}

const ms = (micros: number) => (micros / 1000).toFixed(1)

/** A child the bench owns: both streams and its exit, like any other process it observes. */
const runChild = (command: string, args: ReadonlyArray<string>, options: { readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make(command, [...args], { cwd: options.cwd, env: options.env, extendEnv: true }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode }
      }),
    )
  })

interface Sample {
  readonly rows: number
  /** Reference only: this process measuring the child's whole life, never asserted on. */
  readonly wallMs: number
  readonly attribution: Attribution | undefined
}

/**
 * One run of one workload. A traced run writes its profile into a directory of its own and is accepted on the same checks
 * an untraced one gets: exit 0, then a stdout whose shape decodes. A refused run fails here, so no table row is ever
 * printed from a crash or a shape change.
 */
const sampleOnce = (options: {
  readonly workload: Workload
  readonly bundle: string
  readonly cwd: string
  readonly env: Record<string, string>
  readonly profileDir: string | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const profiler = options.profileDir === undefined ? [] : ['--cpu-prof', `--cpu-prof-dir=${options.profileDir}`, '--cpu-prof-name=profile.cpuprofile']
    const started = performance.now()
    const run = yield* runChild('node', [...profiler, options.bundle, ...options.workload.args], { cwd: options.cwd, env: options.env })
    const wallMs = performance.now() - started
    if (run.exitCode !== 0) return yield* Effect.die(new Error(`${options.workload.name} exited ${run.exitCode}: ${run.stderr.trim()}`))
    const rows = yield* Effect.try({
      try: () => options.workload.rows(run.stdout),
      catch: error => new Error(`${options.workload.name} stdout did not decode: ${String(error)}`),
    })
    const attribution =
      options.profileDir === undefined
        ? undefined
        : attributeProfile(decodeProfile(yield* fs.readFileString(path.join(options.profileDir, 'profile.cpuprofile'))))
    return { rows, wallMs, attribution } satisfies Sample
  })

const profile = (options: {
  readonly bundle: string
  readonly runs: number
  readonly scratch: string
  readonly work: string
  readonly env: Record<string, string>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* Console.log('| workload | samples | attributed ms | registry | module-load | runtime | other | unassigned | rows | traced ms | untraced ms |')
    yield* Console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
    for (const workload of workloads) {
      const traced: Array<Sample> = []
      const untraced: Array<Sample> = []
      for (let run = 0; run < options.runs; run++) {
        const profileDir = path.join(options.scratch, `${workload.name.replaceAll(/[^a-z]+/giu, '-')}-${run}`)
        yield* fs.makeDirectory(profileDir)
        traced.push(yield* sampleOnce({ workload, bundle: options.bundle, cwd: options.work, env: options.env, profileDir }))
        untraced.push(yield* sampleOnce({ workload, bundle: options.bundle, cwd: options.work, env: options.env, profileDir: undefined }))
      }
      const attributions = traced.flatMap(sample => (sample.attribution === undefined ? [] : [sample.attribution]))
      if (attributions.length === 0) return yield* Effect.die(new Error(`${workload.name} produced no profile`))
      const share = (bucket: Bucket) => ms(median(attributions.map(attribution => attribution.shares[bucket].micros)))
      yield* Console.log(
        `| ${workload.name} | ${median(attributions.map(attribution => attribution.samples))} | ${ms(median(attributions.map(attribution => attribution.totalMicros)))} | ${share('registry')} | ${share('module-load')} | ${share('runtime')} | ${share('other')} | ${share('unassigned')} | ${median(traced.map(sample => sample.rows))} | ${median(traced.map(sample => sample.wallMs)).toFixed(0)} | ${median(untraced.map(sample => sample.wallMs)).toFixed(0)} |`,
      )
      yield* Console.log('')
      yield* Console.log(`hottest frames of ${workload.name}, first traced run`)
      for (const node of attributions[0]?.hottest.slice(0, 8) ?? [])
        yield* Console.log(
          `- ${node.bucket}\t${node.samples} samples, ${ms(node.micros)} ms\t${node.functionName || '(module)'} ${node.url.replace(/.*\/(?:dist|apps|packages)\//u, '')}`,
        )
    }
  })

/** One build of the contract-only kernel, counted: what `ops list` reads, measured without the CLI's own startup. */
const countContracts = (passes: number) =>
  Effect.gen(function* () {
    const { contractsPlugin } = yield* Effect.promise(() => import('../src/contracts.ts'))
    const onePass = Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([yield* contractsPlugin])
        const operations = yield* kernel.operations
        return [...operations].length
      }),
    )
    const measured: Array<{ readonly ms: number; readonly operations: number }> = []
    for (let pass = 0; pass < passes; pass++) {
      const started = performance.now()
      const operations = yield* onePass
      measured.push({ ms: performance.now() - started, operations })
    }
    yield* Console.log(
      `contracts kernel\t${measured.map(pass => pass.operations).join(', ')} operations\tmedian build ${median(measured.map(pass => pass.ms)).toFixed(1)} ms`,
    )
  })

const main = Effect.gen(function* () {
  const argv = yield* (yield* Stdio.Stdio).args
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  if (argv[0] === '--count') return yield* countContracts(Number(argv[1] ?? 5))
  const entry = argv[0]
  const runs = Number(argv[1] ?? 3)
  if (entry === undefined) return yield* Effect.die(new Error('usage: node apps/cli/bench/ops-registry-profile.ts <dist/mao.mjs> [runs] — or --count [passes]'))
  if (!(yield* fs.exists(entry))) return yield* Effect.die(new Error(`${entry} does not exist: build it with apps/cli/build.ts`))
  // The children run in the scratch project, so the entry they spawn has to be absolute.
  const bundle = path.resolve(entry)

  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-ops-registry-' })
  const home = path.join(scratch, 'home')
  const work = path.join(scratch, 'project')
  yield* fs.makeDirectory(home)
  yield* fs.makeDirectory(work)
  const env = { NOTRECODE_HOME: home, NOTRECODE_PROJECT: work, NOTRECODE_SHARED_SERVER: 'off' }
  yield* profile({ bundle, runs, scratch, work, env })
})

if (import.meta.main) Effect.scoped(main).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
