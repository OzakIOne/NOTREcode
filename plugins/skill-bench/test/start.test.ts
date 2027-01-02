import * as NodeServices from '@effect/platform-node/NodeServices'
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop/contracts'
import { accountsList, type AccountView, type Quota } from '@notrecode/ai-accounts/contracts'
import { evalsPlugin } from '@notrecode/evals'
import type { EvalTask } from '@notrecode/evals/contracts'
import { EventBuses } from '@notrecode/events-bus/bus'
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import type { NotificationEvent } from '@notrecode/runtime-contracts/notifications'
import { personGateStandIn } from '@notrecode/runtime-contracts/person-only-testing'
import { skillBenchPlugin } from '@notrecode/skill-bench'
import { skillbenchDraft, skillbenchEstimate, skillbenchMatches, skillbenchRun } from '@notrecode/skill-bench/contracts'
import { Effect, FileSystem, Layer, Path, Ref, Schema } from 'effect'

/** The part of the runtime's own operation a draft reads: where task files go. */
const runtimeInfo = defineOperation({
  id: 'runtime.info',
  kind: 'query',
  description: 'The home of the test.',
  input: Schema.Struct({}),
  output: Schema.Struct({ home: Schema.String, project: Schema.Null }),
})

const notes: EvalTask = {
  id: 'demo-notes',
  title: 'Writes a release note',
  prompt: 'Write the release note for 1.2.',
  skill: 'demo',
  files: {},
  scorers: [{ type: 'judge', rubric: 'NOTES.md has a summary line.' }],
  tokenGuess: { input: 1000, output: 100 },
  script: [{ text: ['Written.'] }],
}
/** Asks only whether the skill loads. */
const loads: EvalTask = { ...notes, id: 'demo-loads', scorers: [{ type: 'skill-loaded', name: 'demo' }] }

const account = (id: string, usedPercent: number): AccountView => ({
  account: {
    id,
    displayName: id,
    host: 'local',
    kind: 'claude',
    profileDir: null,
    secret: null,
    provider: null,
    enabled: true,
    priority: 0,
    labels: [],
    allowExtraUsage: false,
    createdAt: 0,
  },
  auth: null,
  // A made-up reading: no plan is asked.
  quota: {
    account: id,
    state: 'known',
    windows: [{ id: 'five_hour', label: 'Session', kind: 'session', usedPercent, resetsAt: Date.UTC(2100, 0, 1), windowMinutes: 300 }],
    extraUsage: null,
    exhausted: usedPercent >= 100,
    exhaustedUntil: usedPercent >= 100 ? Date.UTC(2100, 0, 1) : null,
    remainingPercent: 100 - usedPercent,
    reason: null,
    checkedAt: 0,
  } satisfies Quota,
  readDueAt: null,
})

/** The skill bench and evals over real files and a real database; the accounts are made up, and a turn is only counted. */
const installationWith = (extra: ReadonlyArray<Plugin>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'skill-bench-start-' })
    const dir = path.join(root, 'demo')
    yield* fs.makeDirectory(dir)
    yield* fs.writeFileString(path.join(dir, 'SKILL.md'), '---\nname: demo\ndescription: Use when the user asks for a release note.\n---\nWrite NOTES.md.\n')
    const turns: Array<string> = []
    const accounts = definePlugin({
      id: 'test-installation',
      version: '0.0.0',
      operations: [accountsList, agentRun, runtimeInfo],
      setup: Effect.succeed([
        contribute(accountsList).impl({ name: 'test', run: () => Effect.succeed([account('room', 20), account('spent', 100), account('private', 20)]) }),
        contribute(runtimeInfo).impl({ name: 'test', run: () => Effect.succeed({ home: root, project: null }) }),
        contribute(agentRun).impl({
          name: 'test',
          run: request =>
            Effect.sync(() => {
              turns.push(request.threadId)
              return { runId: request.runId ?? '', started: true, state: 'completed' as const }
            }),
        }),
      ]),
    })
    // Built into the test's scope: the matches are read after the kernel is made.
    const services = yield* Layer.build(Layer.merge(SqliteClient.layer({ filename: ':memory:' }), EventBuses.layerInProcess()))
    const evals = evalsPlugin({ scratchRoot: root, tasks: [notes, loads], accounts: ['room', 'spent'] })
    const kernel = yield* makeKernel([accounts, evals, skillBenchPlugin(), ...extra]).pipe(Effect.provideContext(services))

    return { kernel, dir, turns }
  })
const installation = installationWith([])

const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: 'test' })
const owner: Participant = { id: 'owner', kind: 'human' }
/** Everyone who is not a person at the keyboard: an agent, a trigger's service, and a call made for the owner. */
const others: ReadonlyArray<Participant> = [
  { id: 'agent', kind: 'agent' },
  { id: 'agent', kind: 'agent', onBehalfOf: owner },
  { id: 'triggers', kind: 'service' },
  { id: 'triggers', kind: 'service', onBehalfOf: owner },
  { ...owner, onBehalfOf: { id: 'agent', kind: 'agent' } },
]

const model = 'opus'

describe('starting a match', () => {
  it.effect('is for a person only: an agent, a trigger or a call made for the owner is refused, also for a dry run and a draft', () =>
    Effect.gen(function* () {
      const { kernel, dir, turns } = yield* installation
      const run = kernel.invoke(skillbenchRun, { a: { dir }, model: 'scripted/default', dry: true, budgetMicros: 1, acceptTotalMicros: 0 })
      const draft = kernel.invoke(skillbenchDraft, { source: { dir }, model, account: 'private', budgetMicros: 1 })
      for (const participant of others) {
        for (const denied of [yield* run.pipe(as(participant), Effect.flip), yield* draft.pipe(as(participant), Effect.flip)])
          assert.include(denied._tag === 'OperationDenied' ? denied.reason : denied._tag, 'Ask the person to run `notre skill-bench')
      }
      // The owner passes the guard and reaches the plan's own checks.
      assert.include(String(yield* run.pipe(as(owner), Effect.flip)), 'the eval names no judge')
      // Reading what a match would cost stays open to an agent.
      const estimate = yield* kernel.invoke(skillbenchEstimate, { a: { dir }, model, account: 'room', budgetMicros: 1 }).pipe(as(others[0] ?? owner))
      assert.isAbove(estimate.runs, 0)
      assert.deepStrictEqual(turns, [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('is the owner’s agent’s in full access only on subscription accounts, and a refusal tells the owner nothing', () =>
    Effect.gen(function* () {
      const kept = yield* Ref.make<ReadonlyArray<NotificationEvent>>([])
      const { kernel, dir, turns } = yield* installationWith([personGateStandIn(true, event => Ref.update(kept, notices => [...notices, event]))])
      const ownersAgent = as({ id: 'agent', kind: 'agent', onBehalfOf: owner })
      const judge = { model, account: 'room', budgetMicros: 0 }
      const refusal = <A, E extends { readonly _tag: string }>(call: Effect.Effect<A, E>) =>
        call.pipe(
          ownersAgent,
          Effect.flip,
          Effect.map(denied => ('reason' in denied ? String(denied.reason) : denied._tag)),
        )
      // A player or a judge billed per use may spend beyond the plan: still the person's.
      const billed = [
        yield* refusal(kernel.invoke(skillbenchRun, { a: { dir }, model: 'scripted/default', dry: true, budgetMicros: 1, acceptTotalMicros: 0 })),
        yield* refusal(
          kernel.invoke(skillbenchRun, {
            a: { dir },
            model,
            account: 'room',
            judge: { model: 'scripted/default', budgetMicros: 0 },
            dry: true,
            budgetMicros: 1,
            acceptTotalMicros: 0,
          }),
        ),
        yield* refusal(kernel.invoke(skillbenchDraft, { source: { dir }, model: 'scripted/default', budgetMicros: 1 })),
      ]
      for (const denied of billed) assert.include(denied, 'also in full access, because it spends money. Ask the person to run `notre skill-bench')
      // On subscription accounts it passes the guard and reaches the plan's own checks; their refusal tells nobody.
      const runOn = (id: string) => kernel.invoke(skillbenchRun, { a: { dir }, model, account: id, judge, dry: true, budgetMicros: 1, acceptTotalMicros: 0 })
      assert.include(String(yield* runOn('spent').pipe(ownersAgent, Effect.flip)), 'the plan of the account spent is used up')
      const draft = kernel.invoke(skillbenchDraft, { source: { dir }, model, account: 'private', budgetMicros: 1 })
      assert.include(String(yield* draft.pipe(ownersAgent, Effect.flip)), 'the account private is not listed for evals')
      assert.deepStrictEqual(yield* Ref.get(kept), [])
      assert.deepStrictEqual(turns, [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('is refused when the plan of a contestant or of any judge is used up, or the account is not listed, and nothing starts', () =>
    Effect.gen(function* () {
      const { kernel, dir, turns } = yield* installation
      const judge = (id: string) => ({ model, account: id, budgetMicros: 0 })
      const plan = { a: { dir }, model, budgetMicros: 1 }
      const refused = (input: Omit<typeof skillbenchRun.input.Type, 'acceptTotalMicros'>) =>
        kernel.invoke(skillbenchRun, { ...input, acceptTotalMicros: 0 }).pipe(as(owner), Effect.flip, Effect.map(String))
      assert.include(yield* refused({ ...plan, account: 'spent', judge: judge('room') }), 'the plan of the account spent is used up')
      assert.include(yield* refused({ ...plan, account: 'room', judge: judge('spent') }), 'the plan of the account spent is used up')
      assert.include(yield* refused({ ...plan, account: 'room', judges: [judge('room'), judge('spent')] }), 'the plan of the account spent is used up')
      assert.include(yield* refused({ ...plan, account: 'private', judge: judge('room') }), 'the account private is not listed for evals')
      assert.include(yield* refused({ ...plan, account: 'room', judges: [judge('room'), judge('private')] }), 'the account private is not listed for evals')
      // The same plan on the account with room is not refused.
      const open = yield* kernel.invoke(skillbenchEstimate, { ...plan, account: 'room', judge: judge('room') })
      assert.deepStrictEqual(open.refusals, [])
      assert.deepStrictEqual(turns, [])
      assert.deepStrictEqual(yield* kernel.invoke(skillbenchMatches, {}), [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('on an account leaves out the tasks that only ask whether the skill loads, and says so', () =>
    Effect.gen(function* () {
      const { kernel, dir } = yield* installation
      const plan = { a: { dir }, model, account: 'room', budgetMicros: 1 }
      const estimate = yield* kernel.invoke(skillbenchEstimate, plan)
      assert.deepStrictEqual([estimate.tasks, estimate.leftOut], [['demo-notes'], ['demo-loads']])
      const asked = yield* kernel.invoke(skillbenchEstimate, { ...plan, tasks: ['demo-loads'] }).pipe(Effect.flip)
      assert.include(String(asked), 'only asks whether the skill loads')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('drafts tasks through the eval judge’s own route, so an account nobody listed never reads the skill', () =>
    Effect.gen(function* () {
      const { kernel, dir, turns } = yield* installation
      const draft = (id: string) =>
        kernel
          .invoke(skillbenchDraft, { source: { dir }, model, account: id, budgetMicros: 1, where: 'installation' })
          .pipe(as(owner), Effect.flip, Effect.map(String))
      assert.include(yield* draft('private'), 'the account private is not listed for evals')
      assert.include(yield* draft('spent'), 'the plan of the account spent is used up')
      assert.deepStrictEqual(turns, [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
