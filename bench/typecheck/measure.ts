import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Fiber, FileSystem, type Scope, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `node bench/typecheck/measure.ts [scenario...]`: the wall time and peak resident memory of a typecheck run, one
 * scenario at a time, on the tree the script runs in. It writes each scenario's probe file, runs the command, samples
 * the resident set of the whole process tree every 25 ms, removes the probe and prints one JSON line per run, so the
 * numbers in README.md can be reproduced instead of trusted.
 *
 * Run it from a clean tree: the affected scenarios read the tree's own uncommitted changes against `HEAD`.
 */

const root = new URL('../..', import.meta.url).pathname.replace(/\/$/u, '')

interface Scenario {
  readonly name: string
  readonly runs: number
  /** The files this scenario plants before the run, repo-relative: the change the scope is computed from. */
  readonly probe?: ReadonlyArray<{ readonly path: string; readonly content: string }>
  readonly args: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>>
}

const probes = {
  /** A plugin five of 159 workspace packages reach: the local change an agent makes most of the time. */
  plugin: [{ path: 'plugins/acp/src/__bench-probe.ts', content: 'export const probe: number = 1\n' }],
  /** The kernel, which 151 of 159 packages depend on: a change the whole repository sees. */
  shared: [{ path: 'packages/kernel/src/__bench-probe.ts', content: 'export const probe: number = 1\n' }],
}

const scenarios: ReadonlyArray<Scenario> = [
  {
    name: 'whole-tsrs-default',
    runs: 2,
    args: ['node', 'node_modules/tsrs/bin/tsrs', '--noEmit', '--fast', '-p', 'tsconfig.json'],
  },
  {
    name: 'whole-tsrs-4-checkers',
    runs: 2,
    args: ['node', 'node_modules/tsrs/bin/tsrs', '--noEmit', '--fast', '--checkers', '4', '-p', 'tsconfig.json'],
  },
  {
    name: 'whole-tsrs-1-checker',
    runs: 2,
    args: ['node', 'node_modules/tsrs/bin/tsrs', '--noEmit', '--fast', '--singleThreaded', '-p', 'tsconfig.json'],
  },
  { name: 'typecheck:all-cold', runs: 2, args: ['node', 'tooling/typecheck/main.ts', '--all', '--no-cache'] },
  { name: 'typecheck:all', runs: 2, args: ['node', 'tooling/typecheck/main.ts', '--all'] },
  {
    name: 'typecheck:affected-plugin',
    runs: 3,
    probe: probes.plugin,
    args: ['node', 'tooling/typecheck/main.ts', '--no-cache'],
    env: { NOTRECODE_TYPECHECK_BASE: 'HEAD' },
  },
  {
    name: 'typecheck:affected-shared',
    runs: 2,
    probe: probes.shared,
    args: ['node', 'tooling/typecheck/main.ts', '--no-cache'],
    env: { NOTRECODE_TYPECHECK_BASE: 'HEAD' },
  },
  {
    name: 'typecheck:affected-plugin-cached',
    runs: 2,
    probe: probes.plugin,
    args: ['node', 'tooling/typecheck/main.ts'],
    env: { NOTRECODE_TYPECHECK_BASE: 'HEAD' },
  },
]

/** The resident set of one process and its descendants, in bytes: `ps` per pid, summed over the tree. */
const treeResidentSet = (pid: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make('ps', ['-Ao', 'pid=,ppid=,rss='], { stdin: 'ignore' }))
        const text = yield* Stream.mkString(Stream.decodeText(child.stdout))
        yield* child.exitCode
        return text
      }),
    )
    const rows = handle
      .split('\n')
      .map(line => line.trim().split(/\s+/u))
      .flatMap(parts => (parts.length === 3 ? [{ pid: Number(parts[0]), parent: Number(parts[1]), kib: Number(parts[2]) }] : []))
    const children = new Map<number, Array<number>>()
    const kib = new Map<number, number>()
    for (const row of rows) {
      kib.set(row.pid, row.kib)
      children.set(row.parent, [...(children.get(row.parent) ?? []), row.pid])
    }
    const queue = [pid]
    let total = 0
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      total += kib.get(next) ?? 0
      queue.push(...(children.get(next) ?? []))
    }
    return total * 1024
  })

/** Samples the tree's resident set until the fiber is interrupted, and returns the highest sample. */
const peakResidentSet = (
  pid: number,
): Effect.Effect<{ readonly peak: () => number; readonly stop: Effect.Effect<void> }, never, ChildProcessSpawner.ChildProcessSpawner | Scope.Scope> =>
  Effect.gen(function* () {
    let peak = 0
    const sample = (): Effect.Effect<void> =>
      treeResidentSet(pid).pipe(
        Effect.orElseSucceed(() => 0),
        Effect.tap(bytes =>
          Effect.sync(() => {
            if (bytes > peak) peak = bytes
          }),
        ),
        Effect.asVoid,
      )
    const fiber = yield* Effect.forkScoped(Effect.forever(Effect.flatMap(Effect.sleep('25 millis'), () => sample())))
    return { peak: () => peak, stop: Fiber.interrupt(fiber) }
  })

const measure = (scenario: Scenario) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    for (const probe of scenario.probe ?? []) yield* fs.writeFileString(`${root}/${probe.path}`, probe.content)
    yield* Effect.forEach(
      Array.from({ length: scenario.runs }, (_unused, index) => index + 1),
      run =>
        Effect.gen(function* () {
          const started = Date.now()
          const handle = yield* Effect.scoped(
            Effect.gen(function* () {
              const child = yield* spawner.spawn(
                ChildProcess.make(scenario.args[0] ?? 'node', scenario.args.slice(1), {
                  cwd: root,
                  stdin: 'ignore',
                  env: { ...process.env, ...scenario.env },
                }),
              )
              const sampling = yield* peakResidentSet(Number(child.pid))
              const [stdout] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))], {
                concurrency: 2,
              })
              const code = yield* child.exitCode
              yield* sampling.stop
              return { stdout, code, peak: sampling.peak() }
            }),
          )
          const scope = handle.stdout.split('\n').find(line => line.startsWith('typecheck:')) ?? ''
          yield* Console.log(
            JSON.stringify({
              scenario: scenario.name,
              run,
              wallMs: Date.now() - started,
              peakRssMiB: Math.round(handle.peak / 1048576),
              exitCode: handle.code,
              scope,
            }),
          )
        }),
      { discard: true },
    )
    for (const probe of scenario.probe ?? []) yield* fs.remove(`${root}/${probe.path}`).pipe(Effect.orElseSucceed(() => undefined))
  })

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const wanted = (yield* (yield* Stdio.Stdio).args).filter(argument => argument !== '')
  const selected = wanted.length === 0 ? scenarios : scenarios.filter(scenario => wanted.includes(scenario.name))
  yield* fs.makeDirectory(`${root}/node_modules/.cache/maocode-typecheck`, { recursive: true }).pipe(Effect.ignore)
  yield* Effect.forEach(selected, measure, { discard: true })
})

if (import.meta.main) main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
