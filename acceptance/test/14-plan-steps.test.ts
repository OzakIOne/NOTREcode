import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { buildCli, type Installation, installation, json, maoOk, platform } from './support/installation.ts'
import { repoRoot } from './support/processes.ts'

/**
 * Criterion 14: a plan is steps with win conditions (VISION 8.7). Four claims, all on a scratch installation with the
 * scripted model (no tokens, no network): a plan file is journaled input and the run parks on step 1 of N while its
 * condition is unanswered; an event condition moves it to the next step and a person's approval owns its own step; a
 * rejection parks the step instead of failing the plan; and a `Judge` step's rounds really ask the decision seam, pass
 * when it says pass, and park at its round cap when it keeps saying fail.
 */

/** What `plans.get` must answer: where the plan is, and what holds each step where it is. */
const PlanState = Schema.Struct({
  phase: Schema.String,
  steps: Schema.Array(Schema.Struct({ key: Schema.String, state: Schema.String, condition: Schema.String })),
})

const Started = Schema.Struct({ id: Schema.String, runId: Schema.String })

/**
 * The scripted model: `NOTRECODE_SCRIPTED_MODEL` replays these turns through the real models path, in call order, so a
 * plan's agent rounds and its judge turn cost nothing and answer the same way every run.
 */
const model = (path: Path.Path, where: Installation, turns: ReadonlyArray<unknown>) => {
  const file = path.join(where.root, 'turns.json')
  return Effect.as(where.writeText(file, JSON.stringify(turns)), { NOTRECODE_SCRIPTED_MODEL: file })
}

/** Plan C of the plan's three examples, gated by events and a person instead of project checks so it runs headless. */
const upgradePlan = {
  title: 'Upgrade effect to 4.1.1',
  steps: [
    {
      key: 'pr',
      title: 'Open the PR and wait for CI',
      condition: { _tag: 'Event', name: 'plan.ci', where: [{ path: 'data.conclusion', equals: 'success' }], timeoutHours: 6 },
      loop: {},
    },
    {
      key: 'approve',
      title: 'Approve the upgrade',
      condition: { _tag: 'Approval', reason: 'production', by: ['release-owner'], note: 'CI green on the upgrade branch', timeoutHours: 48 },
      loop: {},
    },
    {
      key: 'land',
      title: 'Land it',
      condition: { _tag: 'Event', name: 'plan.land', where: [{ path: 'data.status', equals: 'landed' }], timeoutHours: 2 },
      loop: {},
    },
  ],
}

/** One judged step with a two-round cap, so a judge that keeps saying fail parks the step instead of looping. */
const judgedPlan = {
  title: 'Say the release note is done',
  steps: [
    {
      key: 'write',
      title: 'Write the release note',
      do: 'Write the release note for the effect upgrade in one paragraph.',
      condition: { _tag: 'Judge', criteria: 'The note names the version, what changed and what a reader must do.' },
      loop: { maxRounds: 2 },
      onFail: { repair: 'Rewrite the note so it names the version it ships.' },
    },
  ],
}

const passVerdict = '{"verdict":"pass","reason":"the note names 4.1.1 and what changed"}'
const failVerdict = '{"verdict":"fail","reason":"the note still does not name the version"}'

describe('criterion 14: a plan runs as steps, each gated by its own win condition', () => {
  it.live(
    'starts from the example plan file, which is journaled as the run input, and parks on step 1 of 3 while its condition is unanswered',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const root = yield* repoRoot
        const cli = yield* buildCli
        const where = yield* installation()
        const env = yield* model(path, where, [{ text: ['Bumped effect and its peers.'] }])
        const file = path.join(root, 'plugins/plans/examples/dependency-upgrade.json')
        // The example is a document a person copies: it decodes, and its first step is a check the engine must run.
        const plan = yield* json(yield* fs.readFileString(file))
        const thread = (yield* maoOk(cli, where, ['threads', 'new', 'upgrade effect'])).stdout.trim().split('\n')[0] ?? ''
        const started = yield* Schema.decodeUnknownEffect(Started)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.start', JSON.stringify({ threadId: thread, plan })], env)).stdout),
        )
        const state = yield* Schema.decodeUnknownEffect(PlanState)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.get', JSON.stringify({ id: started.id })], env)).stdout),
        )
        assert.strictEqual(state.phase, 'waiting')
        assert.deepStrictEqual(
          state.steps.map(step => step.key),
          ['upgrade', 'pr', 'land'],
        )
        assert.strictEqual(state.steps[0]?.state, 'waiting')
        assert.match(state.steps[0]?.condition ?? '', /checks/u)
        assert.strictEqual(state.steps[1]?.state, 'pending')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a Checks step runs the project’s declared checks and completes the plan on the receipt they produced',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const cli = yield* buildCli
        const where = yield* installation()
        // The installation declares one check: `done means checks passed` is what a Checks step asks the project.
        yield* where.writeConfig({
          plugins: { builtin: { 'project-checks': { enabled: true, config: { checks: [{ id: 'green', command: 'echo', args: ['ok'] }] } } } },
        })
        const env = yield* model(path, where, [{ text: ['Fixed the duplicate charge and kept the test.'] }])
        const thread = (yield* maoOk(cli, where, ['threads', 'new', 'a fix the checks prove'])).stdout.trim().split('\n')[0] ?? ''
        const plan = {
          title: 'Ship the fix the checks prove',
          steps: [
            {
              key: 'fix',
              title: 'Fix the duplicate charge',
              do: 'Fix the duplicate charge and keep the test that caught it.',
              condition: { _tag: 'Checks', checks: ['green'] },
            },
          ],
        }
        const started = yield* Schema.decodeUnknownEffect(Started)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.start', JSON.stringify({ threadId: thread, plan })], env)).stdout),
        )
        const state = yield* Schema.decodeUnknownEffect(PlanState)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.get', JSON.stringify({ id: started.id })], env)).stdout),
        )
        assert.strictEqual(state.phase, 'complete', 'the receipt the step ran is what made it done')
        assert.deepStrictEqual(
          state.steps.map(step => [step.key, step.state, step.condition]),
          [['fix', 'done', 'checks']],
        )
        // The receipt is real: the project's own check ran on the plan's thread, and the plan's step names it.
        const receipts = yield* maoOk(cli, where, ['checks', 'runs', '--thread', thread], env)
        assert.match(receipts.stdout, /passed/u)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    60_000,
  )

  it.live(
    'an event moves the plan off a step, a person approves its own step, and the plan completes at the last condition',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const cli = yield* buildCli
        const where = yield* installation()
        const env = yield* model(path, where, [{ text: ['Waiting on CI and the release owner.'] }])
        const thread = (yield* maoOk(cli, where, ['threads', 'new', 'upgrade effect'])).stdout.trim().split('\n')[0] ?? ''
        const started = yield* Schema.decodeUnknownEffect(Started)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.start', JSON.stringify({ threadId: thread, plan: upgradePlan })], env)).stdout),
        )
        const state = () =>
          Effect.flatMap(maoOk(cli, where, ['op', 'run', 'plans.get', JSON.stringify({ id: started.id })], env), ran =>
            Effect.flatMap(json(ran.stdout), parsed => Schema.decodeUnknownEffect(PlanState)(parsed)),
          )

        assert.strictEqual((yield* state()).steps[0]?.state, 'waiting')
        yield* maoOk(cli, where, ['op', 'run', 'runs.signal', JSON.stringify({ runId: started.runId, event: 'plan.ci', data: { conclusion: 'success' } })], env)
        const afterCi = yield* state()
        assert.strictEqual(afterCi.steps[0]?.state, 'done')
        // A person answers the gate, never the agent whose work is reviewed.
        yield* maoOk(cli, where, ['op', 'run', 'plans.approve', JSON.stringify({ id: started.id, key: 'approve' })], env)
        assert.strictEqual((yield* state()).steps[1]?.state, 'done')
        yield* maoOk(cli, where, ['op', 'run', 'runs.signal', JSON.stringify({ runId: started.runId, event: 'plan.land', data: { status: 'landed' } })], env)
        const complete = yield* state()
        assert.strictEqual(complete.phase, 'complete')
        assert.deepStrictEqual(
          complete.steps.map(step => step.state),
          ['done', 'done', 'done'],
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a rejection parks the step instead of failing the plan, and the plan can still be cancelled',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const cli = yield* buildCli
        const where = yield* installation()
        const env = yield* model(path, where, [{ text: ['Waiting on CI and the release owner.'] }])
        const thread = (yield* maoOk(cli, where, ['threads', 'new', 'upgrade effect'])).stdout.trim().split('\n')[0] ?? ''
        const started = yield* Schema.decodeUnknownEffect(Started)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.start', JSON.stringify({ threadId: thread, plan: upgradePlan })], env)).stdout),
        )
        yield* maoOk(cli, where, ['op', 'run', 'runs.signal', JSON.stringify({ runId: started.runId, event: 'plan.ci', data: { conclusion: 'success' } })], env)
        yield* maoOk(cli, where, ['op', 'run', 'plans.reject', JSON.stringify({ id: started.id, key: 'approve', reason: 'wrong version' })], env)
        const parked = yield* Schema.decodeUnknownEffect(PlanState)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.get', JSON.stringify({ id: started.id })], env)).stdout),
        )
        assert.strictEqual(parked.phase, 'waiting')
        assert.strictEqual(parked.steps[1]?.state, 'rejected')
        const cancelled = yield* maoOk(cli, where, ['op', 'run', 'plans.cancel', JSON.stringify({ id: started.id, reason: 'not this week' })], env)
        assert.match(cancelled.stdout, /cancelled/u)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a Judge step asks the decision seam: a pass completes the plan, and a judge that keeps failing parks the step at its cap',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const cli = yield* buildCli
        const where = yield* installation()

        // The seam works on this installation before a plan leans on it: one JSON answer is one verdict.
        const seam = yield* model(path, where, [{ text: [passVerdict] }])
        const verdict = yield* maoOk(
          cli,
          where,
          ['op', 'run', 'decide.ask', JSON.stringify({ question: 'Is the release note written?', criteria: 'It names the version it ships.' })],
          seam,
        )
        assert.include(verdict.stdout, 'pass')

        // A judge that says pass is what completes a Judge step. The scripted turns are one conversation's model calls
        // in order: the step's agent round first, then the verdict.
        const happy = yield* model(path, where, [{ text: ['Wrote the note for 4.1.1.'] }, { text: [passVerdict] }])
        const thread = (yield* maoOk(cli, where, ['threads', 'new', 'release note'])).stdout.trim().split('\n')[0] ?? ''
        const started = yield* Schema.decodeUnknownEffect(Started)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.start', JSON.stringify({ threadId: thread, plan: judgedPlan })], happy)).stdout),
        )
        const passed = yield* Schema.decodeUnknownEffect(PlanState)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.get', JSON.stringify({ id: started.id })], happy)).stdout),
        )
        assert.strictEqual(passed.phase, 'complete')
        assert.deepStrictEqual(
          passed.steps.map(step => [step.key, step.state, step.condition]),
          [['write', 'done', 'judge']],
        )

        // A judge that never passes: the second round is the repair round, and the cap parks the step for a person.
        // Two rounds, and a verdict after each: the second round is the repair the first failure bought.
        const stubborn = yield* model(path, where, [
          { text: ['Wrote the note.'] },
          { text: [failVerdict] },
          { text: ['Rewrote the note with the version in it.'] },
          { text: [failVerdict] },
        ])
        const stubbornThread = (yield* maoOk(cli, where, ['threads', 'new', 'a note nobody accepts'])).stdout.trim().split('\n')[0] ?? ''
        const parked = yield* Schema.decodeUnknownEffect(Started)(
          yield* json(
            (yield* maoOk(cli, where, ['op', 'run', 'plans.start', JSON.stringify({ threadId: stubbornThread, plan: judgedPlan })], stubborn)).stdout,
          ),
        )
        const state = yield* Schema.decodeUnknownEffect(PlanState)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.get', JSON.stringify({ id: parked.id })], stubborn)).stdout),
        )
        assert.strictEqual(state.phase, 'waiting', 'a step out of rounds parks for a person, it does not fail the plan')
        assert.deepStrictEqual(
          state.steps.map(step => step.state),
          ['waiting'],
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    120_000,
  )
})
