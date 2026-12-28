import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess } from 'effect/process'
import { expect } from 'vitest'
import { ChildEnd } from '../../land/child-end.ts'
import { LintAll } from '../main.ts'

/**
 * `node --run lint` was an `&&` chain: the first red step hid every step after it, and one landing line was refused four
 * times in a row at `lint`, once per hidden step (2026-12-13). Every step must run to its end and the summary must name
 * each red one.
 */

const exit = (code: number, text: string) => ['node', '-e', `console.error(${JSON.stringify(text)}); process.exit(${code})`]

it.effect('a red step does not hide the steps after it', () =>
  Effect.gen(function* () {
    const outcomes = yield* LintAll.runAll({
      steps: [
        { name: 'ratchet', command: exit(1, 'over cap: rule-a 3 > 2') },
        { name: 'cycles', command: exit(0, 'no cycle') },
        { name: 'unused', command: exit(1, 'knip: cap exceeded') },
      ],
      concurrency: 2,
    })
    expect(outcomes.map(outcome => [outcome.name, outcome.code, outcome.stderr.trim()])).toEqual([
      ['ratchet', 1, 'over cap: rule-a 3 > 2'],
      ['cycles', 0, 'no cycle'],
      ['unused', 1, 'knip: cap exceeded'],
    ])
    expect(LintAll.summaryLine(outcomes)).toMatch(/^lint: 2 of 3 steps red: ratchet, unused\./u)
  }).pipe(Effect.provide(NodeServices.layer)),
)

/**
 * oxlint obeys every .gitignore above the checkout, also outside a git repository: on a fleet host whose home .gitignore
 * listed `/.cache`, the preflight's lint step read no file under `~/.cache/…/runs` and proved nothing (2026-12-13).
 */
const oxlintSays = (code: number, summary: string) => ['node', '-e', `console.log(${JSON.stringify(summary)}); process.exit(${code})`]

it.effect('a lint step that read no file is red and names the ignore file above the checkout', () =>
  Effect.gen(function* () {
    const [outcome] = yield* LintAll.runAll({
      steps: [{ name: 'oxlint', command: oxlintSays(0, 'Finished in 1ms on 0 files using 10 threads.'), mustReadFiles: true }],
      concurrency: 1,
    })
    expect(outcome?.code).toBe(1)
    expect(outcome?.stderr).toMatch(/^lint read no files: an ignore file above the checkout hides it/mu)
  }).pipe(Effect.provide(NodeServices.layer)),
)

it.effect('a lint step that read files keeps its own exit code and says how many', () =>
  Effect.gen(function* () {
    const outcomes = yield* LintAll.runAll({
      steps: [{ name: 'oxlint', command: oxlintSays(0, 'Finished in 9s on 6612 files with 512 rules using 10 threads.'), mustReadFiles: true }],
      concurrency: 1,
    })
    expect(outcomes.map(outcome => [outcome.code, outcome.stderr])).toEqual([[0, '']])
    expect(LintAll.summaryLine(outcomes)).toBe('lint: all 1 steps green; oxlint read 6612 files')
  }).pipe(Effect.provide(NodeServices.layer)),
)

it('the oxlint step must read files', () => {
  expect(LintAll.steps.find(step => step.name === 'oxlint')?.mustReadFiles).toBe(true)
})

it('an all-green run says so', () => {
  expect(LintAll.summaryLine([{ name: 'ratchet', code: 0, millis: 1, stdout: '', stderr: '' }])).toBe('lint: all 1 steps green')
})

it('runs the steps the old chain ran, in its order, then the tree rule the gate used to run as a test', () => {
  // `commands` lists apps/cli's own command files: a whole-tree rule, so it runs here instead of as a vitest file.
  expect(LintAll.steps.map(step => step.name)).toEqual(['oxlint', 'cycles', 'unused', 'boundaries', 'toolchain-pin', 'dependency-pins', 'plans', 'commands'])
})

it('`node --run lint` is this runner, not an `&&` chain', async () => {
  const manifest: { readonly scripts: Readonly<Record<string, string>> } = await import('../../../package.json', { with: { type: 'json' } }).then(
    module => module.default,
  )
  expect(manifest.scripts['lint']).toBe('node tooling/lint-all/main.ts')
})

/** The landing gate runs only the lint steps a batch reaches, oxlint on its changed files (tooling/land-queue/gate-steps.ts). */
it('a step selection keeps the named steps and hands oxlint the changed files without the read-nothing guard', () => {
  const selected = LintAll.selectSteps({ names: ['oxlint', 'plans'], files: ['plugins/x/src/a.ts'] })
  expect(selected.map(step => [step.name, step.command.at(-1), step.mustReadFiles])).toEqual([
    ['oxlint', 'plugins/x/src/a.ts', false],
    ['plans', 'plans:check', undefined],
  ])
  expect(LintAll.selectSteps({ names: undefined, files: [] })).toEqual(LintAll.steps)
})

/** The landing gate's unit floor runs every tree guard beside the lint, so the lint need not run them a second time. */
it('a lint beside the floor leaves the tree guards out of boundaries, names them, and keeps the other rule tests', () => {
  const tests = ['tooling/plugin-boundaries/test/imports.test.ts', 'tooling/tree-rules/test/tree-rules.test.ts']
  const split = LintAll.withoutGuards({ steps: LintAll.steps, tests })
  expect(split.left).toEqual(['tooling/tree-rules/test/tree-rules.test.ts'])
  expect(split.steps.find(step => step.name === 'boundaries')?.command).toEqual(['node_modules/.bin/vitest', 'run', '--project', 'unit', tests[0]])
  expect(split.steps.filter(step => step.name !== 'boundaries')).toEqual(LintAll.steps.filter(step => step.name !== 'boundaries'))
})

it('a lint without the boundaries step leaves nothing to the floor', () => {
  const steps = LintAll.selectSteps({ names: ['plans'], files: [] })
  expect(LintAll.withoutGuards({ steps, tests: ['tooling/tree-rules/test/tree-rules.test.ts'] })).toEqual({ steps, left: [] })
})

// The handover check runs the lint as one step and compares its findings with main's: a crash beside them must not get lost.
it.live('ends with the code of a step that crashed beside a finding, when it is asked to', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lint-crash-' })
    yield* fs.makeDirectory(path.join(cwd, 'node_modules/.bin'), { recursive: true })
    // KILL leaves no crash dump: one of SEGV would push a real dump out of the few a host keeps.
    yield* fs.writeFileString(path.join(cwd, 'node_modules/.bin/oxlint'), '#!/bin/sh\nkill -KILL $$\n')
    yield* fs.chmod(path.join(cwd, 'node_modules/.bin/oxlint'), 0o755)
    yield* fs.writeFileString(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { 'plans:check': 'exit 1' } }))
    const main = path.resolve(import.meta.dirname, '..', 'main.ts')
    const lint = (...args: ReadonlyArray<string>) =>
      Effect.scoped(
        Effect.flatMap(
          ChildProcess.make('node', [main, '--allow-local', '--steps', 'oxlint,plans', ...args], { cwd, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }),
          ChildEnd.code,
        ),
      )
    expect(yield* Effect.all([lint(), lint('--crash-first')], { concurrency: 2 })).toEqual([1, 137])
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
