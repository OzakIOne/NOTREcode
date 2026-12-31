import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it, vi } from '@effect/vitest'
import { fakeProgram } from '@notrecode/agent-runtimes-test/fake-programs'
import { builtCli } from '@notrecode/cli-testing/served'
import { evalsEstimate, evalsHistory, evalsNew, evalsResults, evalsRun, evalsTasks, type EvalTask } from '@notrecode/evals/contracts'
import { accountsAdd } from '@notrecode/ai-accounts/contracts'
import { Host } from '@notrecode/host'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { threadsList } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { scratch, session } from './evals-session.ts'

const idle: EvalTask = {
  id: 'idle',
  title: 'A transcript that never writes the file',
  prompt: 'Create done.txt containing done.',
  files: {},
  scorers: [{ type: 'file-equals', path: 'done.txt', content: 'done\n' }],
  tokenGuess: { input: 1000, output: 100 },
  script: [{ text: ['I did nothing.'] }],
}

const untouched: EvalTask = {
  id: 'untouched',
  title: 'A task its starting files already pass',
  prompt: 'Leave keep.txt as it is.',
  files: { 'keep.txt': 'keep\n' },
  scorers: [{ type: 'file-equals', path: 'keep.txt', content: 'keep\n' }],
  tokenGuess: { input: 1000, output: 100 },
  script: [{ text: ['Nothing to do.'] }],
}

const twoCalls: EvalTask = {
  id: 'two-calls',
  title: 'A transcript that writes its file in two tool calls',
  prompt: 'Write a.txt and b.txt.',
  files: {},
  scorers: [
    { type: 'file-equals', path: 'a.txt', content: 'a\n' },
    { type: 'file-equals', path: 'b.txt', content: 'b\n' },
  ],
  tokenGuess: { input: 1000, output: 100 },
  script: [
    {
      toolCalls: [
        { id: 'c1', name: 'shell_run', params: { command: 'echo a > a.txt' } },
        { id: 'c2', name: 'shell_run', params: { command: 'echo b > b.txt' } },
      ],
    },
    { text: ['Both written.'] },
  ],
}

// Each run starts `notre` three times on its own scratch home (budget, turn, usage): about 3 s each on an Apple M4.
// Measured 76.7 s on build-box (12 cores, three system files in parallel) for the zero-token test that starts nine
// `notre` processes; CircleCI's 4-vCPU runner hit the old 120 s cap (pipeline 1107, system-2). 240 s is that 76.7 s plus
// the CI box's roughly 3x, so a machine that is merely slow reports nothing red and a hang still fails.
const timeout = 240_000

describe('evals', () => {
  it.live(
    'runs the built-in tasks dry at zero tokens, each in a scratch home removed afterwards, and stores one row per run',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const tasks = yield* kernel.invoke(evalsTasks, {})
            assert.deepStrictEqual(
              tasks.tasks.map(entry => [entry.task.id, entry.source]),
              [
                ['create-file', 'built-in'],
                ['bump-version', 'built-in'],
                ['fix-typo', 'built-in'],
              ],
            )

            const plan = { configs: [{ label: 'executor', preset: 'executor' }], dry: true, budgetMicros: 1 }
            const estimate = yield* kernel.invoke(evalsEstimate, plan)
            assert.deepStrictEqual([estimate.runs.length, estimate.totalMicros, estimate.refusals], [3, 0, []], 'a dry run costs nothing')

            const ran = yield* kernel.invoke(evalsRun, { ...plan, acceptTotalMicros: 0 })
            assert.deepStrictEqual(
              ran.results.map(row => [row.task, row.config, row.preset, row.pass, row.detail, row.costMicros]),
              [
                ['create-file', 'executor', 'executor', true, '', 0],
                ['bump-version', 'executor', 'executor', true, '', 0],
                ['fix-typo', 'executor', 'executor', true, '', 0],
              ],
            )
            assert.deepInclude(ran.summary[0], { config: 'executor', runs: 3, passed: 3, costMicros: 0 })
            assert.deepStrictEqual(yield* dirs.left, [], 'every scratch home and workspace is removed after its run')

            const stored = yield* kernel.invoke(evalsResults, {})
            assert.strictEqual(stored.evalId, ran.evalId)
            assert.deepStrictEqual(stored.results, ran.results, 'the table reads back what the run stored')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'a run works in its own workspace, never the project the server or the calling agent’s shell names',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const dirs = yield* scratch
        const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-evals-project-' })
        // What an installed `notre serve` unit and an agent turn's shell export to everything they start.
        yield* Effect.acquireRelease(
          Effect.sync(() => vi.stubEnv('NOTRECODE_PROJECT', project).stubEnv('NOTRE_PROJECT', project)),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        )
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [twoCalls] } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const ran = yield* kernel.invoke(evalsRun, {
              tasks: ['two-calls'],
              configs: [{ label: 'default' }],
              dry: true,
              budgetMicros: 1,
              acceptTotalMicros: 0,
            })
            assert.deepStrictEqual(yield* fs.readDirectory(project), [], 'the open project is untouched')
            assert.deepStrictEqual(
              ran.results.map(row => [row.pass, row.detail]),
              [[true, '']],
            )
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'installs a skill in the run’s own home or runs without one, records the skills the turn loaded, and keeps the reply and changed files',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const trigger: EvalTask = {
          id: 'trigger',
          title: 'Loads the demo skill, then writes out.txt',
          prompt: 'Write out.txt.',
          files: { 'keep.txt': 'keep\n' },
          scorers: [
            { type: 'skill-loaded', name: 'demo' },
            { type: 'file-equals', path: 'out.txt', content: 'x\n' },
          ],
          tokenGuess: { input: 1000, output: 100 },
          script: [
            { toolCalls: [{ id: 'c1', name: 'skills_get', params: { name: 'demo' } }] },
            { toolCalls: [{ id: 'c2', name: 'shell_run', params: { command: 'echo x > out.txt' } }] },
            { text: ['Done.'] },
          ],
        }
        const files = { 'SKILL.md': '---\nname: demo\ndescription: Write out.txt files.\n---\nWrite x.\n' }
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [trigger] } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const ran = yield* kernel.invoke(evalsRun, {
              configs: [
                { label: 'installed', skill: { name: 'demo', files, mode: 'installed' } },
                { label: 'none', skill: 'none' },
              ],
              dry: true,
              keep: true,
              budgetMicros: 1,
              acceptTotalMicros: 0,
            })
            assert.deepStrictEqual(
              ran.results.map(row => [row.config, row.skill, row.skillMode, row.skillsLoaded, row.pass]),
              [
                ['installed', 'demo', 'installed', ['demo'], true],
                ['none', null, null, [], false],
              ],
              'the installed skill loads; with no skill the same call finds nothing',
            )
            assert.isString(ran.results[0]?.skillHash)
            assert.deepStrictEqual(ran.results[0]?.submission, { reply: 'Done.', files: { 'out.txt': 'x\n' }, truncated: false })
            assert.deepStrictEqual(yield* dirs.left, [])
            const stored = yield* kernel.invoke(evalsResults, { evalId: ran.evalId })
            assert.deepStrictEqual(stored.results, ran.results, 'skills and submissions read back')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'plays a listed account through the agent path on its own CLI and profile, copies no login anywhere, and dry-runs it for nobody',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.dirname(dirs.runs)
        const profile = path.join(root, 'profile')
        const bin = path.join(root, 'bin')
        const log = path.join(root, 'log.txt')
        yield* fs.makeDirectory(profile)
        yield* fs.makeDirectory(bin)
        yield* fs.writeFileString(path.join(profile, '.credentials.json'), 'made-up-login')
        // The fake `claude` of the agent-runtimes tests, which also says where it ran and which copies of the login it finds.
        const fake = fakeProgram('fake-cli.mjs')
        yield* fs.writeFileString(
          path.join(bin, 'claude'),
          [
            '#!/bin/sh',
            `case "$1" in auth) echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0;; esac`,
            `case "$*" in *stream-json*) { echo "profile=$CLAUDE_CONFIG_DIR"; echo "cwd=$(pwd -P)"; echo "args=$*"; echo "copies=$(grep -rl made-up-login ${dirs.runs} ${dirs.home} 2>/dev/null; find ${dirs.runs} -type l)"; } >> ${log}; printf 'done\\n' > done.txt;; esac`,
            `exec "${process.execPath}" ${fake} "$@"`,
          ].join('\n'),
        )
        yield* fs.chmod(path.join(bin, 'claude'), 0o755)
        const before = process.env.PATH
        process.env.PATH = `${bin}:${before ?? ''}`
        yield* Effect.addFinalizer(() => Effect.sync(() => void (process.env.PATH = before)))
        const writes: EvalTask = {
          ...idle,
          script: [
            { toolCalls: [{ id: 'c1', name: 'shell_run', params: { command: `grep -rl "made-up-logi[n]" "$NOTRECODE_HOME/.." || echo done > done.txt` } }] },
            { text: ['Done.'] },
          ],
        }
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [writes], accounts: ['claude-eval'] } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            for (const id of ['ai-accounts', 'agent-runtimes']) yield* kernel.invokeEncoded('plugins.enable', { id })
            yield* kernel.invoke(accountsAdd, { id: 'claude-eval', kind: 'claude', profileDir: profile })
            const configs = [{ label: 'sub', account: 'claude-eval', model: 'opus' }]
            const ran = yield* kernel.invoke(evalsRun, { configs, budgetMicros: 1, acceptTotalMicros: 0 })
            assert.deepStrictEqual(
              ran.results.map(row => [row.task, row.pass, row.detail]),
              [['idle', true, '']],
            )
            const seen = yield* fs.readFileString(log)
            assert.include(seen, `profile=${yield* fs.realPath(profile)}`, 'the CLI signs in from the account’s own profile')
            assert.include(seen, `cwd=${yield* fs.realPath(dirs.runs)}/eval-`)
            assert.include(seen, '--safe-mode')
            assert.match(seen, /^copies=$/m)
            assert.deepStrictEqual(yield* dirs.left, [])
            assert.deepStrictEqual((yield* kernel.invoke(threadsList, {})).threads, [], 'the run leaves no thread behind')
            yield* fs.remove(log)
            const dry = yield* kernel.invoke(evalsRun, { configs, dry: true, budgetMicros: 1, acceptTotalMicros: 0 })
            assert.deepStrictEqual(
              dry.results.map(row => [row.pass, row.detail]),
              [[true, '']],
            )
            assert.isFalse(yield* fs.exists(log), 'a dry run starts no CLI')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'scores a run whose files differ as failed, and refuses a plan above the accepted total or an unpriced real run',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [idle, untouched] } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            // A turn that never ran is not graded: its untouched fixture would otherwise pass `untouched`.
            const unrun = yield* kernel.invoke(evalsRun, {
              tasks: ['untouched'],
              configs: [{ label: 'broken', preset: 'nobody' }],
              dry: true,
              budgetMicros: 1,
              acceptTotalMicros: 0,
            })
            assert.deepInclude(unrun.results[0], { task: 'untouched', pass: false, score: 0, scores: [] })
            assert.include(unrun.results[0]?.detail ?? '', 'did not run')
            // A role template brings its preset: the cheap executor runs under the executor preset.
            const ran = yield* kernel.invoke(evalsRun, {
              tasks: ['idle'],
              configs: [{ label: 'cheap', template: 'cheap-executor' }],
              dry: true,
              budgetMicros: 1,
              acceptTotalMicros: 0,
            })
            assert.deepStrictEqual(
              ran.results.map(row => [row.task, row.preset, row.pass]),
              [['idle', 'executor', false]],
            )
            const unknown = yield* kernel.invoke(evalsEstimate, { configs: [{ label: 'who', template: 'nobody' }], dry: true, budgetMicros: 1 })
            assert.include(unknown.refusals.join('\n'), 'nobody')
            // A CLI agent plays only on an account listed for evals: with none listed, a price does not let it in.
            const subscription = yield* kernel.invoke(evalsEstimate, {
              configs: [{ label: 'luna', agent: 'codex', model: 'gpt-6-luna', price: { inputPerMillion: 100_000, outputPerMillion: 500_000 } }],
              budgetMicros: 1_000_000,
            })
            assert.match(subscription.refusals.join('\n'), /no codex account is listed for evals: list one with `notre config set evals\.accounts/)
            assert.include(ran.results[0]?.detail ?? '', 'done.txt')

            const unpriced = yield* Effect.flip(
              kernel.invoke(evalsRun, { configs: [{ label: 'nowhere', model: 'nowhere/model' }], budgetMicros: 1_000_000, acceptTotalMicros: 1_000_000 }),
            )
            assert.strictEqual(unpriced._tag, 'EvalRefused')
            assert.include(unpriced.hint, 'evals.estimate')
            const estimate = yield* kernel.invoke(evalsEstimate, { configs: [{ label: 'nowhere', model: 'nowhere/model' }], budgetMicros: 1_000_000 })
            assert.include(estimate.refusals.join('\n'), 'nowhere/model')
            assert.include(estimate.refusals.join('\n'), 'notre config set models.prices', 'the refusal names a setting notre config knows')
            // A priced model: the estimate is shown before the run, and a run above the accepted total never starts.
            const priced = { configs: [{ label: 'flash', model: 'scripted/default' }], budgetMicros: 1_000_000 }
            const shown = yield* kernel.invoke(evalsEstimate, priced)
            assert.isAbove(shown.totalMicros, 0)
            assert.deepStrictEqual(shown.refusals, [])
            const above = yield* Effect.flip(kernel.invoke(evalsRun, { ...priced, acceptTotalMicros: shown.totalMicros - 1 }))
            assert.strictEqual(above._tag, 'EvalRefused')
            assert.include(above.hint, `acceptTotalMicros: ${shown.totalMicros}`)
            assert.deepStrictEqual(yield* dirs.left, [], 'a refused plan never made a scratch home')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'grades a run with weighted scorers and a judge on its own budget, and records the judge model and its spend',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const plan: EvalTask = {
          id: 'plan',
          title: 'A plan judged by rubric',
          prompt: 'Plan the split of utils.ts.\nDo not edit files.',
          files: { 'utils.ts': 'export const a = 1\n' },
          scorers: [
            { type: 'judge', rubric: 'Each chunk names its failing-first test.', weight: 2 },
            { type: 'file-equals', path: 'utils.ts', content: 'export const a = 1\n' },
            { type: 'command', run: 'test ! -e PLAN.md' },
          ],
          threshold: 0.8,
          tokenGuess: { input: 1000, output: 100 },
          script: [{ text: ['1. Move a to a.ts; test: a.test.ts fails first.'] }],
        }
        yield* session(
          // The installation's own scripted model is the judge: it answers the verdict, at the priced rate.
          {
            home: dirs.home,
            evals: { scratchRoot: dirs.runs, tasks: [plan] },
            judgeTurns: [{ text: ['```json\n{"score": 0.7, "reason": "one chunk has no test"}\n```'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const base = { configs: [{ label: 'planner' }], dry: true, budgetMicros: 1 }
            const unjudged = yield* kernel.invoke(evalsEstimate, base)
            assert.include(unjudged.refusals.join('\n'), 'judge: { model, budgetMicros }', 'a judge scorer needs a judge model')
            const tight = yield* kernel.invoke(evalsEstimate, { ...base, judge: { model: 'scripted/default', budgetMicros: 1 } })
            assert.isAbove(tight.judgeMicros, 1)
            assert.include(tight.refusals.join('\n'), 'raise judge.budgetMicros', 'the judge has a hard budget of its own')

            const judge = { model: 'scripted/default', budgetMicros: 1_000_000 }
            const shown = yield* kernel.invoke(evalsEstimate, { ...base, judge })
            assert.deepStrictEqual(shown.refusals, [])
            assert.strictEqual(shown.totalMicros, shown.judgeMicros, 'a dry run spends only on its judge')
            const ran = yield* kernel.invoke(evalsRun, { ...base, judge, acceptTotalMicros: shown.totalMicros })
            const row = ran.results[0]
            assert.deepStrictEqual(
              row?.scores.map(line => [line.type, line.score, line.weight]),
              [
                ['judge', 0.7, 2],
                ['file-equals', 1, 1],
                ['command', 1, 1],
              ],
            )
            assert.strictEqual(row?.score, (0.7 * 2 + 1 + 1) / 4)
            assert.isTrue(row?.pass, '0.85 reaches the 0.8 threshold')
            assert.strictEqual(row?.judgeModel, 'scripted/default')
            assert.isAbove(row?.judgeCostMicros ?? 0, 0, 'the judge call is priced and recorded apart from the run')
            assert.include(row?.detail ?? '', 'one chunk has no test')
            assert.deepInclude(ran.summary[0], { config: 'planner', runs: 1, passed: 1 })
            const stored = yield* kernel.invoke(evalsResults, {})
            assert.deepStrictEqual(stored.results, ran.results, 'scores and the judge read back from the table')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'scaffolds a task file with evals.new that runs dry at once, and records the task and role hashes the history compares by',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [] }, judgeTurns: [{ text: ['{"score": 0.9, "reason": "a short usage section"}'] }] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const created = yield* kernel.invoke(evalsNew, { name: 'usage-docs' })
            assert.match(created.file, /evals\/usage-docs\.eval\.json$/, 'no project is open: it goes to the installation')
            const again = yield* Effect.flip(kernel.invoke(evalsNew, { name: 'usage-docs' }))
            assert.strictEqual(again._tag, 'EvalRefused', 'an existing task file is never overwritten')

            const listed = yield* kernel.invoke(evalsTasks, {})
            assert.deepStrictEqual(
              listed.tasks.map(entry => [entry.task.id, entry.source]),
              [['usage-docs', created.file]],
            )
            const hash = listed.tasks[0]?.hash ?? ''
            const judge = { model: 'scripted/default', budgetMicros: 1_000_000 }
            const plan = { configs: [{ label: 'exec', template: 'executor' }], dry: true, budgetMicros: 1, judge }
            const shown = yield* kernel.invoke(evalsEstimate, plan)
            assert.deepStrictEqual(shown.refusals, [])
            const ran = yield* kernel.invoke(evalsRun, { ...plan, acceptTotalMicros: shown.totalMicros })
            assert.deepInclude(ran.results[0], { task: 'usage-docs', pass: true, role: 'executor', taskHash: hash, skillHash: null })
            assert.match(ran.results[0]?.roleHash ?? '', /^[0-9a-f]{64}$/)

            // An edited task file is a new hash: the history keeps both, so a changed task never compares as the same one.
            yield* fs.writeFileString(created.file, (yield* fs.readFileString(created.file)).replace('"threshold": 0.8', '"threshold": 0.7'))
            const rerun = yield* kernel.invoke(evalsRun, { ...plan, acceptTotalMicros: shown.totalMicros })
            const history = yield* kernel.invoke(evalsHistory, { task: 'usage-docs' })
            assert.deepStrictEqual(
              history.map(row => [row.evalId, row.config, row.passed, row.runs]),
              [
                [rerun.evalId, 'exec', 1, 1],
                [ran.evalId, 'exec', 1, 1],
              ],
            )
            assert.notStrictEqual(history[0]?.taskHash, history[1]?.taskHash)
            assert.strictEqual(history[0]?.roleHash, history[1]?.roleHash, 'the role did not change')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'no person answers in an eval: the run turns questions off, and a turn past its time limit is stopped and scored 0',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const notre = yield* builtCli
        // A question would park the turn until its time limit: the run's home turns questions off, so the agent never has the tool.
        const asks: EvalTask = {
          id: 'asks',
          title: 'Reads whether questions are on in its home',
          prompt: 'Record the questions setting.',
          files: {},
          scorers: [{ type: 'file-contains', path: 'questions.txt', text: 'agent-loop.questions = {"enabled":false}' }],
          tokenGuess: { input: 1000, output: 100 },
          script: [
            {
              toolCalls: [
                {
                  id: 'c1',
                  name: 'shell_run',
                  params: { command: `"${process.execPath}" --no-warnings ${notre} config get agent-loop.questions > questions.txt` },
                },
              ],
            },
            { text: ['Done.'] },
          ],
        }
        const slow: EvalTask = {
          id: 'slow',
          title: 'A turn that outlives its time limit',
          prompt: 'Wait.',
          files: {},
          scorers: [{ type: 'command', run: 'true' }],
          tokenGuess: { input: 1000, output: 100 },
          script: [{ toolCalls: [{ id: 'c1', name: 'shell_run', params: { command: 'sleep 60' } }] }, { text: ['Done.'] }],
        }
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [asks, slow] } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const ran = yield* kernel.invoke(evalsRun, { configs: [{ label: 'plain' }], dry: true, budgetMicros: 1, acceptTotalMicros: 0, timeoutSeconds: 20 })
            assert.deepInclude(ran.results[0], { task: 'asks', pass: true }, `no question can park the turn: ${ran.results[0]?.detail}`)
            assert.deepInclude(ran.results[1], { task: 'slow', pass: false, score: 0, stopped: 'timeout' })
            assert.include(ran.results[1]?.detail ?? '', 'timed out after 20 s')
            assert.deepStrictEqual(yield* dirs.left, [], 'a stopped turn leaves no scratch home behind')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'stops a turn whose streamed output, at the configuration’s price, would pass the run’s budget, and records it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // 4 000 characters of prose, then a call that would hold the turn for a minute: the guard stops it at the prose.
        const chatty: EvalTask = {
          id: 'chatty',
          title: 'A turn that writes far past its budget',
          prompt: 'Write a lot.',
          files: {},
          scorers: [{ type: 'command', run: 'true' }],
          tokenGuess: { input: 10, output: 10 },
          script: [{ text: ['x'.repeat(4_000)] }, { toolCalls: [{ id: 'c1', name: 'shell_run', params: { command: 'sleep 60' } }] }, { text: ['Done.'] }],
        }
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [chatty] } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            // 1 000 µ$ an output token at the API rate, and a 100 000 µ$ budget: 100 tokens of output pass it.
            const priced = { label: 'priced', price: { inputPerMillion: 0, outputPerMillion: 1_000_000_000 } }
            const ran = yield* kernel.invoke(evalsRun, { configs: [priced], dry: true, budgetMicros: 100_000, acceptTotalMicros: 0, timeoutSeconds: 50 })
            assert.deepInclude(ran.results[0], { task: 'chatty', pass: false, score: 0, stopped: 'budget' }, ran.results[0]?.detail)
            assert.include(ran.results[0]?.detail ?? '', "would pass the run's budget of 100000 µ$")
            assert.deepStrictEqual(
              (yield* kernel.invoke(evalsResults, {})).results.map(row => row.stopped),
              ['budget'],
            )
            assert.deepStrictEqual(yield* dirs.left, [], 'a stopped turn leaves no scratch home behind')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'stops the run home’s process supervisor before removing the home, so what it still writes cannot fail the cleanup',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const host = yield* Host
        const fs = yield* FileSystem.FileSystem
        const pidFile = `${dirs.runs}/../supervised.pid`
        // A supervised process outlives the turn and keeps creating files in the workspace while the run removes it.
        const writer: EvalTask = {
          id: 'writer',
          title: 'Starts a process that keeps writing',
          prompt: 'Start the writer.',
          files: {},
          scorers: [{ type: 'command', run: 'true' }],
          tokenGuess: { input: 10, output: 10 },
          script: [
            {
              toolCalls: [
                {
                  id: 'c1',
                  name: 'processes_start',
                  params: { name: 'writer', command: `echo $$ > "${pidFile}"; i=0; while :; do i=$((i+1)); : > tick-$i; done` },
                },
              ],
            },
            { text: ['Started.'] },
          ],
        }
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [writer] } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const ran = yield* kernel.invoke(evalsRun, { configs: [{ label: 'plain' }], dry: true, budgetMicros: 1, acceptTotalMicros: 0 })
            assert.deepInclude(ran.results[0], { task: 'writer', pass: true }, ran.results[0]?.detail)
            assert.deepStrictEqual(yield* dirs.left, [], 'the scratch home is removed')
          }),
        )
        const pid = Number((yield* fs.readFileString(pidFile)).trim())
        assert.isFalse(yield* host.isAlive(pid), 'the process the run started is stopped with its home')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'a configuration enables plugins and sets settings in each run’s home, and each row counts the turn’s tool calls',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [twoCalls] } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const ran = yield* kernel.invoke(evalsRun, {
              configs: [
                { label: 'codemode', plugins: ['codemode'], settings: { 'codemode.toolMode': 'both', 'codemode.prestart': false } },
                { label: 'bad-setting', plugins: ['codemode'], settings: { 'codemode.toolMode': 'sometimes' } },
              ],
              dry: true,
              budgetMicros: 1,
              acceptTotalMicros: 0,
            })
            assert.deepStrictEqual(
              ran.results.map(row => [row.config, row.pass, row.toolCalls]),
              [
                ['codemode', true, 2],
                ['bad-setting', false, 0],
              ],
            )
            assert.include(ran.results[1]?.detail ?? '', 'codemode.toolMode', 'a setting the run home refuses is named in the row')
            assert.deepInclude(ran.summary[0], { config: 'codemode', toolCalls: 2 })
            const stored = yield* kernel.invoke(evalsResults, {})
            assert.deepStrictEqual(stored.results, ran.results, 'the tool-call count reads back')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )
})
