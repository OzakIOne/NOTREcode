import { Effect } from 'effect'
import type { Selection } from './contracts.ts'
import { treeGuardsIn } from './tree-guards.ts'

/**
 * A landing's unit run under a time budget (owner, 2026-12-08: "a landing (a batch of 4) must take 3–6 minutes at most;
 * we don't need to run all these tests every time"). The record says what a test file loaded, not what it checks: a test
 * that boots the runtime loads every built-in plugin, so 863 modules each reach 500 or more unit files and a line over
 * five packages selects 700–2,000 of them (tooling/land-queue/README.md). The gate runs what is closest to
 * the change until the budget is spent; the rest is `deferred` to the whole unit project main-check runs after every push.
 *
 * Order, each tier shortest first:
 * 1. test files the change touched, and files no record knows (Vitest runs a file without a record);
 * 2. the tree guards, which read the tree and so are near every change;
 * 3. test files of a workspace package the change touched (`plugins/x`, `apps/y`);
 * 4. test files whose own source imports a changed module by name;
 * 5. the rest.
 *
 * Tiers 1 and 2 always run. A file whose recorded time is over `maxFileSeconds` never runs in a gate whatever its tier:
 * it is deferred and named in `slow`, so the slowest file in a gate is the cap, not a 296 s site build.
 *
 * Each file costs its recorded time plus `fileOverheadSeconds`: Vitest's recorded `duration` leaves out the file's
 * import, transform and setup, which were 52 % of the lander's worker time (2026-12-08, m1 shard: 855 files, 124.76 s,
 * tests 48 %). Without it the shortest-first fill packs the budget with tiny files: the first budgeted gate ran 1,862
 * files for 1,095 recorded s and its tests step still took 405 s, against 503–643 s for the whole 2,080 files.
 */

/** A recorded time in seconds per test file (main-check's `results.json`), and the time assumed for a file it lacks. */
interface Durations {
  readonly seconds: ReadonlyMap<string, number>
  readonly unknownSeconds: number
}

interface BudgetInput {
  readonly selection: Extract<Selection, { _tag: 'Selected' }>
  /** The paths the change touched, relative to the checkout. */
  readonly changed: ReadonlyArray<string>
  readonly durations: Durations
  /** The seconds tiers 3–5 may spend: recorded time plus `fileOverheadSeconds` per file. */
  readonly budgetSeconds: number
  readonly maxFileSeconds: number
  /** What one more file costs beyond its recorded time (import, transform, setup). */
  readonly fileOverheadSeconds: number
  /** A test file's source, by path relative to the checkout (`''` when unreadable). */
  readonly text: (file: string) => Effect.Effect<string>
}

/** The workspace package a path belongs to: its first two segments (`plugins/threads`), or the path itself at the root. */
const packageOf = (path: string) => path.split('/').slice(0, 2).join('/')

const moduleStem = (path: string) => {
  const base = path.slice(path.lastIndexOf('/') + 1)
  return /\.(ts|tsx|mts|cts|js|mjs)$/u.test(base) && !base.endsWith('.d.ts') && !base.includes('.test.') ? base.replace(/\.[^.]+$/u, '') : undefined
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/**
 * `selection` cut to the budget: `files` is what the gate runs, `deferred` what it leaves to main's full run. Nothing is
 * dropped silently: every selected file is in exactly one of the two.
 */
export const budgeted = Effect.fn('test-select budget')(function* (input: BudgetInput) {
  const { selection, durations } = input
  const secondsOf = (file: string) => durations.seconds.get(file) ?? durations.unknownSeconds
  const costOf = (file: string) => secondsOf(file) + input.fileOverheadSeconds
  const shortestFirst = (files: ReadonlyArray<string>) => [...files].sort((left, right) => secondsOf(left) - secondsOf(right) || left.localeCompare(right))
  const changed = new Set(input.changed)
  const packages = new Set(input.changed.map(packageOf))
  const stems = [...new Set(input.changed.flatMap(path => moduleStem(path) ?? []))].filter(stem => stem !== 'index')
  const importsChanged =
    stems.length === 0 ? undefined : new RegExp(`(?:from|import)\\s*\\(?\\s*['"][^'"]*/(?:${stems.map(escaped).join('|')})(?:\\.[a-z]+)?['"]`, 'u')
  const guards = new Set(treeGuardsIn(selection.files))
  const unrecorded = new Set(selection.unrecorded)
  const slow = selection.files.filter(file => (durations.seconds.get(file) ?? 0) > input.maxFileSeconds)
  const candidates = selection.files.filter(file => !slow.includes(file))

  const always = candidates.filter(file => changed.has(file) || unrecorded.has(file) || guards.has(file))
  const rest = candidates.filter(file => !always.includes(file))
  const near = rest.filter(file => packages.has(packageOf(file)))
  const pending = rest.filter(file => !near.includes(file))
  const importers =
    importsChanged === undefined
      ? []
      : (yield* Effect.forEach(pending, file => Effect.map(input.text(file), text => (importsChanged.test(text) ? [file] : [])), { concurrency: 32 })).flat()
  const others = rest.filter(file => !near.includes(file) && !importers.includes(file))

  const run = [...always]
  const deferred = [...slow]
  let spent = 0
  for (const file of [...shortestFirst(near), ...shortestFirst(importers), ...shortestFirst(others)]) {
    if (spent + costOf(file) <= input.budgetSeconds) {
      run.push(file)
      spent += costOf(file)
    } else deferred.push(file)
  }
  const runUnrecorded = selection.unrecorded.filter(file => run.includes(file))
  const answer: Extract<Selection, { _tag: 'Selected' }> = {
    ...selection,
    files: run.sort(),
    recorded: run.length - runUnrecorded.length,
    unrecorded: runUnrecorded,
  }
  if (deferred.length === 0) return answer
  return {
    ...answer,
    deferred: {
      files: deferred.sort(),
      seconds: Math.round(deferred.reduce((sum, file) => sum + secondsOf(file), 0)),
      slow: slow.sort(),
      budgetSeconds: input.budgetSeconds,
    },
  }
})
