import { Clock, Console, Duration, Effect, Option, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CacheContext } from '../cache/cache.ts'
import { readTree, type Tree } from '../cache/inputs.ts'
import { ChildEnd } from '../land/child-end.ts'
import { GateInputs } from '../land/gate-inputs.ts'
import { gateTask, passFor, recordPass } from './cache.ts'

/**
 * The repository's gates as data: what each runs, how long it may take and which paths it reads, so a gate whose paths
 * a change does not touch can be skipped or served from the result cache. The fleet's gate steps
 * (`tooling/land-queue/gate-steps.ts`) and the cache workers (`tooling/cache/worker.ts`) read this one table, and
 * `runCommand` is the one way the tooling runs a process with a timeout and its output read back.
 */

class GatesFailed extends Schema.TaggedError<GatesFailed>()('GatesFailed', {
  message: Schema.String,
  hint: Schema.String,
  failures: Schema.Array(Schema.String),
}) {}

export interface GateOutcome {
  readonly name: string
  readonly ok: boolean
  readonly millis: number
  readonly detail: string
}

export interface Gate {
  readonly name: string
  readonly command: ReadonlyArray<string>
  readonly timeout: Duration.Input
  readonly hint: string
  /**
   * The repo paths this gate reads. A base that moves without touching any of them leaves the gate's result valid, so a
   * moved base reruns only what it invalidated. Absent means the whole tree: any move invalidates such a gate.
   */
  readonly paths?: ReadonlyArray<string> | undefined
  /**
   * `never` marks a gate the result cache must not serve: one whose verdict depends on more than the tree it is run on
   * (`budget-ratchet` reads two commits). Absent means the gate is a function of its `paths` and may be cached.
   */
  readonly cache?: 'never' | undefined
}

/**
 * `regen` replaces `docs` plus `sdk` once `node --run regen` exists (chunk A); until then the same coverage runs as two
 * separate checks, as the landing checklist has it.
 */
const gateList = (input: { readonly regen: boolean; readonly budgetRange: { readonly base: string; readonly tip: string } }): ReadonlyArray<Gate> => [
  {
    name: 'budget-ratchet',
    command: ['node', `${import.meta.dirname}/../caps-ratchet/main.ts`, input.budgetRange.base, input.budgetRange.tip],
    timeout: '120 seconds',
    hint: 'Lower the budgets or explain each justified increase in a Budget-Raise: <reason> trailer.',
    paths: GateInputs.budgetFiles,
    // It compares two commits, so no tree of one checkout keys it.
    cache: 'never',
  },
  {
    name: 'typecheck',
    command: ['node', '--run', 'typecheck:all'],
    timeout: '600 seconds',
    hint: 'Fix the type errors it printed.',
    paths: [...GateInputs.codeTrees, ...GateInputs.rootConfig],
  },
  {
    name: 'lint',
    command: ['node', '--run', 'lint'],
    timeout: '900 seconds',
    hint: 'Fix the findings; never raise a cap in tooling/knip/caps.json.',
    paths: [...GateInputs.codeTrees, ...GateInputs.lintConfig],
  },
  {
    name: 'fmt',
    command: ['node', '--run', 'fmt:check'],
    timeout: '300 seconds',
    hint: 'Run `node --run fmt`.',
    paths: [...GateInputs.formattedTrees, ...GateInputs.fmtConfig],
  },
  ...(input.regen
    ? [
        {
          name: 'regen',
          command: ['node', '--run', 'regen', '--', '--check'],
          timeout: '900 seconds',
          hint: 'Run `node --run regen`, then land again; generated files are regenerated, never merged.',
          paths: [...GateInputs.regeneratedFrom, ...GateInputs.rootConfig],
        } satisfies Gate,
      ]
    : [
        {
          name: 'docs',
          command: ['node', 'docs/src/main.ts', 'check'],
          timeout: '600 seconds',
          hint: 'Run `node --run docs:build`.',
          paths: ['docs', 'apps', 'packages', 'tooling/docs', ...GateInputs.rootConfig],
        } satisfies Gate,
        {
          name: 'sdk',
          command: ['node', '--run', 'sdk:gen', '--', '--check'],
          timeout: '300 seconds',
          hint: 'Run `node --run sdk:gen`.',
          paths: ['packages', 'apps', ...GateInputs.rootConfig],
        } satisfies Gate,
      ]),
  {
    name: 'map',
    command: ['node', 'verification/src/scratch/main.ts', 'map', '--check'],
    timeout: '600 seconds',
    hint: 'Run `node --run map -- --fix` for the registry columns, then fill the cells the fix stages as TODO by hand.',
    paths: [...GateInputs.mapInputs, ...GateInputs.rootConfig],
  },
  {
    name: 'features',
    command: ['node', '--run', 'features:check'],
    timeout: '600 seconds',
    hint: 'A features.json names a file it cannot find: update it.',
    paths: [...GateInputs.featuresInputs, ...GateInputs.rootConfig],
  },
  {
    name: 'obvious',
    command: ['node', '--run', 'obvious:check'],
    timeout: '600 seconds',
    hint: 'Run `node --run obvious:check -- --update` or fix the surface it names.',
    paths: [...GateInputs.obviousTrees, ...GateInputs.rootConfig],
  },
]

interface GateSelection {
  /** Gates whose input the moved paths touch: their result has to be earned again. */
  readonly invalidated: ReadonlyArray<Gate>
  /** Gates whose recorded result still holds. */
  readonly reused: ReadonlyArray<Gate>
}

/**
 * Which declared gates one changed-path set invalidates. A gate that declares no paths reads the whole tree, so it is
 * always invalidated; a gate that declares paths is invalidated when a changed path is one of them or lies under one.
 * Matching is on whole segments, so `packages` covers `packages/src/a.ts` and never `packages-other/a.ts`, and there
 * are no globs: a map a person cannot read at a glance is worse than the time it saves. The same ten lines live in
 * `plugins/project-checks/src/paths.ts` on purpose — `tooling/gates` must not import a plugin package — and they are
 * duplicated rather than extracted until both call sites stabilise.
 */
const selectGates = (input: { readonly changedPaths: ReadonlyArray<string>; readonly declared: ReadonlyArray<Gate> }): GateSelection => {
  const changed = input.changedPaths.map(path => path.replace(/\/+$/u, '')).filter(path => path.length > 0)
  const covers = (declared: string) => changed.some(file => file === declared || file.startsWith(`${declared}/`))
  const invalidated: Array<Gate> = []
  const reused: Array<Gate> = []
  for (const gate of input.declared) {
    const paths = gate.paths ?? []
    if (paths.length === 0 || paths.some(covers)) invalidated.push(gate)
    else reused.push(gate)
  }
  return { invalidated, reused }
}

const limited = (text: string, limit = 12) => {
  const lines = text
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim().length > 0)
  return lines.slice(Math.max(0, lines.length - limit)).join('\n')
}

interface CommandResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

/**
 * One child process, bounded by a timeout; a timeout kills it and reports `timedOut`, never a code of 0. A child the host
 * killed or could not start answers with the host's code (`child-end.ts`).
 */
const runCommand = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Record<string, string | undefined> | undefined
  readonly timeout: Duration.Input
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const { command, args } = yield* ChildEnd.direct({ command: input.command, args: input.args, cwd: input.cwd })
      const handle = yield* spawner.spawn(ChildProcess.make(command, [...args], { cwd: input.cwd, env: input.env, extendEnv: true }))
      const run = Effect.all([ChildEnd.code(handle), Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 'unbounded',
      })
      const finished = yield* run.pipe(Effect.timeoutOption(input.timeout))
      return yield* Option.match(finished, {
        onNone: (): Effect.Effect<CommandResult> => Effect.succeed({ code: -1, stdout: '', stderr: '', timedOut: true }),
        onSome: ([code, stdout, stderr]) => Effect.succeed({ code, stdout, stderr, timedOut: false }),
      })
    }),
  ).pipe(
    Effect.catchTag('PlatformError', error => {
      if (ChildEnd.spawnRefused(error)) return Effect.succeed<CommandResult>({ code: ChildEnd.refused, stdout: '', stderr: error.message, timedOut: false })

      return Effect.fail(
        new GatesFailed({
          message: `Could not start \`${input.command}\`: ${error.message}`,
          hint: 'Check that the tool is installed and on PATH inside the workspace.',
          failures: [],
        }),
      )
    }),
  )

/** One gate in its own process: the exit code, and the tail of what it printed when it failed. */
const runGateOnce = Effect.fn('gate once run')(function* (input: {
  readonly gate: Gate
  readonly cwd: string
  readonly env?: Record<string, string | undefined> | undefined
}) {
  const [command = '', ...args] = input.gate.command
  const started = yield* Clock.currentTimeMillis
  const result = yield* runCommand({ command, args, cwd: input.cwd, env: input.env, timeout: input.gate.timeout })
  const millis = (yield* Clock.currentTimeMillis) - started

  const ok = result.code === 0 && !result.timedOut
  const detail = ok
    ? ''
    : result.timedOut
      ? `timed out after ${String(input.gate.timeout)}`
      : limited(result.stderr === '' ? result.stdout : `${result.stdout}\n${result.stderr}`)
  return { name: input.gate.name, ok, millis, detail } satisfies GateOutcome
})

/** The tree as content ids, or `None` when git cannot read it: a cache that cannot key a gate never skips it. */
const treeAt = (cwd: string) =>
  readTree(cwd).pipe(
    Effect.map(Option.some),
    Effect.orElseSucceed(() => Option.none<Tree>()),
  )

/**
 * One gate with the shared result cache asked first: a pass a trusted key signed for exactly this tree, on this OS and
 * architecture, skips the process and reports `cached <key> from <machine>`; a fresh pass is written back only when the
 * inputs did not move while it ran, because a pass for other bytes proves nothing. A gate with no key, a failing gate and
 * a cache this machine cannot use all fall through to the process. A context with `read: false` (`--no-cache`) skips the
 * lookup and still records: forcing one run must not cost the next land the pass it earned.
 */
const runGate = Effect.fn('gate run')(function* (input: {
  readonly gate: Gate
  readonly cwd: string
  readonly env?: Record<string, string | undefined> | undefined
  readonly cache?: CacheContext | undefined
}) {
  const cache = input.cache
  if (cache === undefined || gateTask(input.gate) === undefined) return yield* runGateOnce(input)
  const before = yield* treeAt(input.cwd)
  if (Option.isNone(before)) return yield* runGateOnce(input)
  if (cache.read) {
    const pass = yield* passFor({ gate: input.gate, tree: before.value, context: cache })
    if (Option.isSome(pass)) {
      const line = `cached ${pass.value.key.slice(0, 12)} from ${pass.value.machine}`
      yield* Console.log(line)
      return { name: input.gate.name, ok: true, millis: 0, detail: line } satisfies GateOutcome
    }
  }
  const outcome = yield* runGateOnce(input)
  if (!outcome.ok) return outcome
  const after = yield* treeAt(input.cwd)
  if (Option.isNone(after)) return outcome
  const stable = after.value.size === before.value.size && [...after.value].every(([file, id]) => before.value.get(file) === id)
  if (!stable) return outcome
  yield* recordPass({ gate: input.gate, tree: after.value, context: cache, millis: outcome.millis, log: '' })

  return outcome
})

export const Gates = {
  gateList,
  selectGates,
  runCommand,
  runGate,
} as const
