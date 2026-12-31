import { makeKernelWithBus } from '../../../packages/events-bus/src/testing.ts'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '../../../packages/kernel/test/invocation.ts'
import { withDatabaseFile } from '../../../packages/storage/test/database.ts'
import { backlogCreate, backlogUpdate } from '../../../plugins/backlog/src/contracts.ts'
import { backlogPlugin } from '../../../plugins/backlog/src/plugin.ts'
import { inboxList } from '../../../plugins/inbox/src/contracts.ts'
import { makeInboxPlugin } from '../../../plugins/inbox/src/plugin.ts'
import { runKind, RunScope, runsGet, runsList, runsPlugin, runsStart } from '../../../plugins/runs/src/index.ts'
import { threadsPlugin } from '../../../plugins/threads/src/index.ts'
import { threadsCreate } from '../../../plugins/threads/src/contracts.ts'
import { ShellJobs, toolsCorePlugin, Workspace } from '../../../plugins/tools-core/src/index.ts'
import { SqlitePlatform } from '../../../packages/storage/src/platform-sqlite.ts'
import { workspacesRevision } from '../../../plugins/workspace/src/contracts.ts'
import { Effect, Layer, Ref, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { fleetOrdersRetryReview, providerRecoveryPlugin, recoveryRunIdOf } from '../notre-provider-recovery.ts'

/**
 * A terminal provider failure on a native order attempt is backed off, not replayed. R14 keeps the receipt that proves
 * the provider answered 5xx and that the turn may still have run effects; this suite drives the local plugin that turns
 * that receipt into one owner notice at 5, 10 and 20 minutes, with a durable lineage keyed by the failed attempt.
 *
 * Everything is real: the runs engine and its journal, the inbox that records a notification, the backlog item whose
 * `attempt` link names the thread, and a fixture run kind that journals the same intent, account and recorded revision
 * agent-runtimes writes before failing. Time is the effect testing clock, so a due instant is one `TestClock.adjust`;
 * the restart between two due instants builds a second kernel on the same database file.
 */
const alice = human('alice', { correlationId: 'provider-recovery' })
const timeout = 30_000

const gatewayText = (status: number) =>
  `Vibe provider temporarily unavailable (HTTP ${status}); retry the turn once the provider answers, and check any effects it already ran.`

/** The failure a fixture gateways reports: the normalized text agent-runtimes writes for a terminal Vibe 5xx. */
class FixtureProviderFailure extends Schema.TaggedError<FixtureProviderFailure>()('FixtureProviderFailure', { message: Schema.String }) {}

const fixtureTurn = definePlugin({
  id: 'fixture-vibe-turn',
  version: '1.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: 'fixture.vibe-turn',
      description: 'One Vibe turn: journals the dispatch intent, the account and the recorded workspace, then fails with the text the runtime normalizes.',
      startOperation: null,
      input: Schema.Struct({
        threadId: Schema.String,
        commit: Schema.String,
        account: Schema.String,
        mode: Schema.Literals(['gateway', 'html', 'codex', 'success']),
        status: Schema.Int,
      }),
      output: Schema.Struct({ answered: Schema.Boolean }),
      run: input =>
        Effect.gen(function* () {
          const scope = yield* RunScope
          if (input.mode === 'success') return { answered: true }
          yield* scope.record('external-intent', { nonce: 'nonce-1', agent: 'vibe', threadId: input.threadId })
          yield* scope.record('quota-admission', { quota: 'unreported', account: input.account, host: null })
          yield* scope.record('model-1', { workspace: { changeId: 'k'.repeat(32), commitId: input.commit, repos: [] } })
          const message =
            input.mode === 'gateway'
              ? gatewayText(input.status)
              : input.mode === 'html'
                ? "Vibe's provider answered with an HTML page, not a model response, so this failure cannot be classified; inspect the preserved session with `vibe --resume <session-id>` in the turn's workspace before retrying."
                : 'codex reported an error the run could not type'
          return yield* new FixtureProviderFailure({ message })
        }),
    }),
  ]),
})

/** The one `workspaces.revision` a test reads: a mutable commit the test moves to model a workspace that drifted. */
const fixtureWorkspace = (current: Ref.Ref<string>) =>
  definePlugin({
    id: 'fixture-workspace-revision',
    version: '1.0.0',
    operations: [workspacesRevision],
    setup: Effect.succeed([
      contribute(workspacesRevision).impl({
        name: 'fixture',
        run: () =>
          Effect.map(Ref.get(current), commitId => ({
            changeId: 'k'.repeat(32),
            commitId,
            repos: [{ name: 'repo', vcs: 'jj' as const, changeId: 'k'.repeat(32), commitId }],
          })),
      }),
    ]),
  })

const commit = 'a'.repeat(40)

/** One kernel on `filename`: runs, the inbox, the backlog board, the revision fixture, the failing turn and the plugin. */
const boot = (input: { readonly filename: string; readonly orders: ReadonlyArray<string> | null; readonly current: Ref.Ref<string> }) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(SqlitePlatform.node({ filename: input.filename }))
    const tools = yield* Layer.build(Layer.merge(Workspace.layer(input.filename), ShellJobs.layer))
    const kernel = yield* makeKernelWithBus([
      runsPlugin({ timerPollInterval: '1 day' }),
      threadsPlugin,
      toolsCorePlugin(),
      makeInboxPlugin({}),
      backlogPlugin({}),
      fixtureWorkspace(input.current),
      fixtureTurn,
      ...(input.orders === null ? [] : [providerRecoveryPlugin({ ownerId: alice.participant.id, orders: input.orders })]),
    ]).pipe(Effect.provideContext(services), Effect.provideContext(tools))

    return kernel
  })

/** A native order whose attempt link names the thread the failed run belongs to. */
const nativeOrder = (kernel: KernelShape, threadId: string) =>
  Effect.gen(function* () {
    const item = yield* kernel.invoke(backlogCreate, { title: 'native order', status: 'doing' }).pipe(withInvocation(alice))
    yield* kernel.invoke(backlogUpdate, { id: item.id, addLinks: [{ type: 'thread', target: threadId, relation: 'attempt' }] }).pipe(withInvocation(alice))

    return item.id
  })

const failedRun = (
  kernel: KernelShape,
  threadId: string,
  input: {
    readonly runId: string
    readonly mode?: 'gateway' | 'html' | 'codex' | 'success'
    readonly status?: number
    readonly account?: string
    readonly commit?: string
  },
) =>
  kernel.invoke(runsStart, {
    kind: 'fixture.vibe-turn',
    runId: input.runId,
    threadId,
    input: { threadId, commit: input.commit ?? commit, account: input.account ?? 'acct-1', mode: input.mode ?? 'gateway', status: input.status ?? 502 },
  })

const review = (kernel: KernelShape, runId: string) => kernel.invoke(fleetOrdersRetryReview, { runId }).pipe(withInvocation(alice))

const noticesOf = (kernel: KernelShape) =>
  kernel.invoke(inboxList, { status: 'all', limit: 50 }).pipe(
    withInvocation(alice),
    Effect.map(list => list.items.filter(item => item.kind === 'notification' || item.title.includes('Vibe'))),
  )

/**
 * Moves the test clock until `count` notices exist. Each step is a clock advancement and a scheduler yield, never a real
 * sleep: the runs timer parks on `Clock`, so the testing clock is the only thing that makes a due instant happen.
 */
const untilNotices = (kernel: KernelShape, count: number) =>
  Effect.gen(function* () {
    for (let step = 0; step < 80; step++) {
      const notices = yield* noticesOf(kernel)
      if (notices.length >= count) return notices
      yield* TestClock.adjust('1 millis')
      yield* Effect.yieldNow
    }
    const notices = yield* noticesOf(kernel)

    assert.strictEqual(notices.length, count, `expected ${count} notices, saw ${notices.length}`)
    return notices
  })

/**
 * The installation's own state, written before the recovery plugin is configured: a native order and the failed attempt
 * it names. The kernel that writes it is closed first, so exactly one recovery plugin reads the journal afterwards.
 */
const setupAttempt = (input: {
  readonly filename: string
  readonly current: Ref.Ref<string>
  readonly runId: string
  readonly mode?: 'gateway' | 'html' | 'codex' | 'success'
  readonly status?: number
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const kernel = yield* boot({ filename: input.filename, orders: null, current: input.current })
      const thread = yield* kernel.invoke(threadsCreate, { title: 'native order attempt' }).pipe(withInvocation(alice))
      const itemId = yield* nativeOrder(kernel, thread.id)
      yield* Effect.exit(failedRun(kernel, thread.id, { runId: input.runId, mode: input.mode ?? 'gateway', status: input.status ?? 502 }))
      const detail = yield* kernel.invoke(runsList, { kind: 'fixture.vibe-turn' })

      assert.strictEqual(detail[0]?.state, input.mode === 'success' ? 'completed' : 'failed', 'the fixture attempt settled as asked')
      return { itemId, threadId: thread.id }
    }),
  )

describe('fleet provider recovery: one owner notice per due instant, never a retry', () => {
  // 30 s: two kernels on one database file, the runs timer under the test clock.
  it.effect(
    'posts one notice at 5, 10 and 20 minutes across a restart, nothing at attempt four, and never launches a CLI',
    () =>
      withDatabaseFile('provider-recovery.sqlite', filename =>
        Effect.gen(function* () {
          // Session one: the failure is reviewed, the lineage opens once, and the first due instant posts one notice.
          const current = yield* Ref.make(commit)
          const { itemId } = yield* setupAttempt({ filename, current, runId: 'failed-attempt-1' })
          const first = yield* Effect.scoped(
            Effect.gen(function* () {
              const kernel = yield* boot({ filename, orders: [itemId], current })
              const opened = yield* review(kernel, 'failed-attempt-1')
              assert.strictEqual(opened.state, 'watching', `the allowlisted attempt opens one backup: ${opened.message}`)
              assert.strictEqual(opened.itemId, itemId)
              assert.strictEqual(opened.recoveryRunId, recoveryRunIdOf('failed-attempt-1'))
              assert.strictEqual(opened.gatewayStatus, 502)
              assert.deepStrictEqual(opened.dueMinutes, [5, 10, 20])
              // A duplicate delivery, before any due instant, finds the same lineage.
              const duplicate = yield* review(kernel, 'failed-attempt-1')
              assert.strictEqual(duplicate.state, 'existing')
              assert.strictEqual(duplicate.recoveryRunId, opened.recoveryRunId)
              const runs = yield* kernel.invoke(runsList, {})
              assert.strictEqual(runs.filter(run => run.kind === 'fleetOrders.providerRecovery').length, 1, 'one lineage exists')
              assert.strictEqual(runs.length, 2, 'the failed attempt and its one backup: no lander, no fresh turn was started')
              const parked = yield* kernel.invoke(runsList, { kind: 'fleetOrders.providerRecovery' })
              assert.strictEqual(parked[0]?.state, 'waiting', 'the lineage parks on its first due instant')
              assert.deepStrictEqual(yield* noticesOf(kernel), [], 'nothing is posted before the first instant')

              return { opened, itemId }
            }),
          )
          // Session two: a second kernel on the same journal continues the same lineage at the next due instants.
          const second = yield* Effect.scoped(
            Effect.gen(function* () {
              const { kernel } = yield* repairableSecond(filename, first.opened.recoveryRunId ?? '', first.itemId, current)
              assert.deepStrictEqual(yield* noticesOf(kernel), [], 'the restart itself posts nothing')
              yield* TestClock.adjust('5 minutes')
              const notices = yield* untilNotices(kernel, 1)
              assert.strictEqual(notices.length, 1, 'the restart posts the notice the journal was waiting for')
              yield* TestClock.adjust('5 minutes')
              const two = yield* untilNotices(kernel, 2)
              assert.strictEqual(two.length, 2, 'the 10-minute notice posts')
              yield* TestClock.adjust('10 minutes')
              const three = yield* untilNotices(kernel, 3)
              assert.strictEqual(three.length, 3, 'the 20-minute notice posts')
              assert.isTrue(
                three.every(notice => notice.body.includes('agent.run')),
                'every notice links the same-thread review',
              )
              assert.isTrue(
                three.every(notice => notice.body.includes('nothing was resumed or replayed')),
                'no notice claims a retry',
              )
              // Nothing at attempt four: the lineage is complete, and no fourth instant exists.
              yield* TestClock.adjust('1 hour')
              const still = yield* noticesOf(kernel)
              assert.strictEqual(still.length, 3, 'the lineage stops at three notices')
              const run = yield* kernel.invoke(runsList, { kind: 'fleetOrders.providerRecovery' })
              assert.strictEqual(run[0]?.state, 'completed')
              const after = yield* review(kernel, 'failed-attempt-1')
              assert.strictEqual(after.state, 'existing', 'a delivery after the lineage completed still opens nothing')
              assert.strictEqual((yield* noticesOf(kernel)).length, 3, 'and posts no fourth notice')

              return { notices }
            }),
          )
          assert.isDefined(second)
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    timeout,
  )

  // 30 s: one kernel; each variant is a run, a board and the test clock, with no timer firing.
  it.effect(
    'holds the ambiguous, the changed, the unpublished and the unknown instead of guessing a retry',
    () =>
      withDatabaseFile('provider-recovery-holds.sqlite', filename =>
        Effect.gen(function* () {
          const current = yield* Ref.make(commit)
          const { itemId, threadId } = yield* setupAttempt({ filename, current, runId: 'successful-1', mode: 'success' })
          const movedAttemptSetup = yield* setupAttempt({ filename, current, runId: 'moved-1' })
          const kernel = yield* boot({ filename, orders: [itemId, movedAttemptSetup.itemId], current })

          // A run that is not failed, an unknown run, and a successful turn all hold.
          const succeeded = yield* review(kernel, 'successful-1')
          assert.strictEqual(succeeded.state, 'hold')
          assert.include(succeeded.message, 'not failed')
          const unknown = yield* review(kernel, 'no-such-run')
          assert.strictEqual(unknown.state, 'hold')
          assert.include(unknown.message, 'No run')

          // A transport page with no status, and an untyped Codex failure, are human holds, never a guessed retry.
          yield* Effect.exit(failedRun(kernel, threadId, { runId: 'html-1', mode: 'html' }))
          const html = yield* review(kernel, 'html-1')
          assert.strictEqual(html.state, 'hold')
          assert.include(html.message, 'cannot be classified')
          yield* Effect.exit(failedRun(kernel, threadId, { runId: 'codex-1', mode: 'codex' }))
          const codex = yield* review(kernel, 'codex-1')
          assert.strictEqual(codex.state, 'hold')
          assert.include(codex.message, 'Codex')

          // A workspace that moved past the recorded revision holds: the reminder no longer describes the attempt.
          yield* Ref.set(current, 'b'.repeat(40))
          const moved = yield* review(kernel, 'moved-1')
          assert.strictEqual(moved.state, 'hold')
          assert.include(moved.message, 'moved past the revision')

          // An order outside the allowlist opens nothing, and an allowlisted one whose workspace is current opens once.
          yield* Ref.set(current, commit)
          const foreignThread = yield* kernel.invoke(threadsCreate, { title: 'foreign order attempt' }).pipe(withInvocation(alice))
          const otherItem = yield* kernel.invoke(backlogCreate, { title: 'not allowlisted', status: 'doing' }).pipe(withInvocation(alice))
          yield* kernel
            .invoke(backlogUpdate, {
              id: otherItem.id,
              addLinks: [{ type: 'thread', target: foreignThread.id, relation: 'attempt' }],
            })
            .pipe(withInvocation(alice))
          yield* Effect.exit(failedRun(kernel, foreignThread.id, { runId: 'foreign-1', status: 503 }))
          const foreign = yield* review(kernel, 'foreign-1')
          assert.strictEqual(foreign.state, 'hold')
          assert.include(foreign.message, 'not in this plugin’s allowlist')

          // Nothing above started a lineage, ran a turn or posted a notice.
          const recoveryRuns = (yield* kernel.invoke(runsList, { kind: 'fleetOrders.providerRecovery' })).length
          assert.strictEqual(recoveryRuns, 0, 'every hold created no lineage')
          assert.deepStrictEqual(yield* noticesOf(kernel), [], 'every hold posted no notice')
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    timeout,
  )
})

/** The second lifetime for the restart case: the same order, the same database, a new kernel and its own timer fiber. */
const repairableSecond = (filename: string, recoveryRunId: string, itemId: string, current: Ref.Ref<string>) =>
  Effect.gen(function* () {
    const kernel = yield* boot({ filename, orders: [itemId], current })
    const detail = yield* kernel.invoke(runsList, { kind: 'fleetOrders.providerRecovery' })
    assert.isTrue(
      detail.some(run => run.runId === recoveryRunId && run.state === 'waiting'),
      'the restart finds the parked lineage on the journal',
    )
    // The boot hands the parked lineage back to this kernel's timer: the same durable id, never a second lineage.
    const parked = yield* kernel.invoke(runsGet, { runId: recoveryRunId })
    const start = { kind: 'fleetOrders.providerRecovery', runId: recoveryRunId, input: parked.input }
    const kicked = yield* parked.threadId === null ? kernel.invoke(runsStart, start) : kernel.invoke(runsStart, { ...start, threadId: parked.threadId })

    assert.strictEqual(kicked.runId, recoveryRunId, 'the restart kicks the same lineage, not a new one')
    return { kernel }
  })
