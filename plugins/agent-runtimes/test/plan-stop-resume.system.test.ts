import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import {
  agentExternalAccount,
  agentExternalAccountFailed,
  agentExternalPlanCheck,
  agentExternalRateLimits,
  agentExternalSessionCarry,
  type ExternalAccountLease,
  ExternalAccountUnavailable,
} from '@notrecode/agent-runtime-contracts/accounts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsGet, runsList, runsWatch } from '@notrecode/runs'
import { RunStates } from '@notrecode/runs/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Clock, Effect, Ref, Schedule, type Scope, Stream } from 'effect'
import { messagesOf, scratch, type Scratch, session, textOf } from './harness.ts'
import { configSet, threadSettings } from './thread-settings.ts'
import { countOf, eventually, serverProcess, shortLease, threadSaying, turnHome, turnsOf } from './turn-home.ts'

/** Two fake CLI starts and up to two SQLite boots per test. */
const timeout = 30_000

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

/** What the accounts know, kept outside the runtime so a second boot reads what the first one learned. */
interface Plans {
  readonly profiles: string
  /** The accounts in the order they are used. */
  readonly order: ReadonlyArray<string>
  /** The accounts whose plan is spent. */
  readonly spent: Ref.Ref<ReadonlySet<string>>
  /** When the spent plans are full again, or null before the first strict turn asked. */
  readonly resetAt: Ref.Ref<number | null>
  readonly resetAfter: number
  /** The account that has room once the reset is over. */
  readonly refilled: string
}

const plansOf = (dirs: Scratch, input: { readonly order: ReadonlyArray<string>; readonly resetAfter: number }) =>
  Effect.gen(function* () {
    const plans: Plans = {
      profiles: `${dirs.home}/profiles`,
      order: input.order,
      spent: yield* Ref.make<ReadonlySet<string>>(new Set()),
      resetAt: yield* Ref.make<number | null>(null),
      resetAfter: input.resetAfter,
      refilled: 'ok',
    }

    return plans
  })

/**
 * A stand-in for `@notrecode/ai-accounts`: accounts in a fixed order, a plan that is spent once its CLI reported that the
 * provider bills it (or refused it), and a strict lease that takes the first account with room or names the reset.
 */
const planAccounts = (plans: Plans) => {
  const lease = (account: string): ExternalAccountLease => ({ account, environment: { CLAUDE_CONFIG_DIR: `${plans.profiles}/${account}` } })
  const spend = (account: string) => Ref.update(plans.spent, spent => new Set([...spent, account]))

  return definePlugin({
    id: 'fixture-plan-accounts',
    version: '1.0.0',
    operations: [agentExternalAccount, agentExternalAccountFailed, agentExternalPlanCheck, agentExternalRateLimits, agentExternalSessionCarry],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'plans',
        run: request =>
          Effect.gen(function* () {
            const spent = yield* Ref.get(plans.spent)
            const allowed = request.requiredAccount === undefined ? plans.order : [request.requiredAccount]
            const free = allowed.find(account => !request.exclude.includes(account) && !(request.strictQuota === true && spent.has(account)))
            if (free !== undefined) return lease(free)
            const now = yield* Clock.currentTimeMillis
            const known = yield* Ref.get(plans.resetAt)
            if (known !== null && now >= known) return lease(plans.refilled)
            const resetAt = known ?? now + plans.resetAfter
            yield* Ref.set(plans.resetAt, resetAt)

            return yield* new ExternalAccountUnavailable({
              agent: request.agent,
              message: 'every account is spent',
              hint: 'Wait for the reset.',
              resetAt,
            })
          }),
      }),
      contribute(agentExternalAccountFailed).impl({ name: 'refused', run: request => Effect.as(spend(request.account), { retry: true }) }),
      contribute(agentExternalRateLimits).impl({
        name: 'reported',
        run: request => Effect.as(request.windows.some(window => window.overage === true) ? spend(request.account) : Effect.void, {}),
      }),
      contribute(agentExternalPlanCheck).impl({
        name: 'plan',
        run: request =>
          Effect.map(Ref.get(plans.spent), spent => ({
            stop: spent.has(request.account) ? { message: `stopped on account ${request.account}: plan spent`, until: null } : null,
            nextCheckMs: 600_000,
          })),
      }),
      contribute(agentExternalSessionCarry).impl({ name: 'carry', run: () => Effect.succeed({ carried: true, detail: 'copied' }) }),
    ]),
  })
}

const boot = <A, E>(dirs: Scratch, plans: Plans, quotaResume: boolean, use: Effect.Effect<A, E, Kernel>) =>
  session({ ...dirs, mode: 'claude', runtimeOptions: { quotaResume }, plugins: [threadSettings(), planAccounts(plans)] }, use)

/** A turn that answered part of `answer-first` and was then stopped: its run id and why it says it ended. */
const stoppedTurn = (input: Pick<typeof agentRun.input.Type, 'model' | 'route'> = {}, kept?: typeof agentRun.input.Type.route) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'a long job' })
    if (kept !== undefined) yield* kernel.invoke(configSet, { key: 'agent-loop.modelRoute', value: { ...kept }, scope: 'thread', thread: thread.id })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'answer-first' }] })
    const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true, ...input })
    const run = yield* kernel.invoke(runsGet, { runId: started.runId })
    assert.strictEqual(run.state, 'failed')
    assert.include(textOf(yield* messagesOf(thread.id)), 'half done', 'it had answered before it was stopped')

    return { threadId: thread.id, runId: started.runId, reason: run.reason ?? '' }
  })

/** What the follow-up of every stopped turn is called: its run id is this and the stopped one's. */
const followUpPrefix = 'quota-resume-1-'

const followUpId = (runId: string) => `${followUpPrefix}${runId}`

const settled = (runId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.stream(runsWatch, { runId }).pipe(
      Stream.filter(event => event.event._tag === 'Lifecycle' && RunStates.isTerminal(event.event.state)),
      Stream.runHead,
      Effect.andThen(kernel.invoke(runsGet, { runId })),
    ),
  )

/** The follow-up once its row exists, and once it is parked when `parked` is asked. */
const followUpOf = (runId: string, parked = false) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.invoke(runsGet, { runId: followUpId(runId) }).pipe(
      Effect.filterOrFail(run => !parked || run.state === 'waiting'),
      Effect.retry({ schedule: Schedule.spaced('50 millis'), times: 200 }),
    ),
  )

const wentOnAs = (plans: Plans, threadId: string, account: string) =>
  Effect.map(messagesOf(threadId), messages => {
    const text = textOf(messages)
    assert.include(text, `profile:${plans.profiles}/${account}`)
    assert.include(text, 'prompt:answer-first', 'the same message is read again')
    assert.match(text, /resume:sess-(?:billed|exhausted)/u, 'the session that holds the work so far is resumed')
  })

// Orchestrator order 57ae5ed6 (2026-12-24): turns stopped by their plan stayed stopped until a person restarted them.
describe.concurrent('a turn stopped after it began, because its plan is spent', () => {
  live('goes on by itself on the next account that has room', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const plans = yield* plansOf(dirs, { order: ['billed', 'ok'], resetAfter: 600_000 })
      yield* boot(
        dirs,
        plans,
        true,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const stopped = yield* stoppedTurn()
          assert.match(stopped.reason, /plan spent/u)
          assert.match(stopped.reason, /goes on by itself/u)
          const follow = yield* followUpOf(stopped.runId)
          const done = yield* settled(follow.runId)
          assert.strictEqual(done.state, 'completed', done.reason ?? '')
          assert.deepInclude(done.output, { account: 'ok' })
          yield* wentOnAs(plans, stopped.threadId, 'ok')
          assert.strictEqual((yield* kernel.invoke(runsList, { threadId: stopped.threadId, limit: 10 })).length, 2, 'one stop starts one turn')
        }),
      )
    }),
  )

  live('goes on too when the provider itself refused it half way', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const plans = yield* plansOf(dirs, { order: ['exhausted', 'ok'], resetAfter: 600_000 })
      yield* boot(
        dirs,
        plans,
        true,
        Effect.gen(function* () {
          const stopped = yield* stoppedTurn()
          const done = yield* settled((yield* followUpOf(stopped.runId)).runId)
          assert.strictEqual(done.state, 'completed', done.reason ?? '')
          yield* wentOnAs(plans, stopped.threadId, 'ok')
        }),
      )
    }),
  )

  live('keeps the model it was asked to run on', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const plans = yield* plansOf(dirs, { order: ['billed', 'ok'], resetAfter: 600_000 })
      yield* boot(
        dirs,
        plans,
        true,
        Effect.gen(function* () {
          const stopped = yield* stoppedTurn({ model: 'claude-code/haiku' })
          const follow = yield* followUpOf(stopped.runId)
          assert.deepInclude(follow.input, { model: 'claude-code/haiku' })
          yield* settled(follow.runId)
        }),
      )
    }),
  )

  live('goes on elsewhere when only its call had named the spent account', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const plans = yield* plansOf(dirs, { order: ['billed', 'ok'], resetAfter: 600_000 })
      yield* boot(
        dirs,
        plans,
        true,
        Effect.gen(function* () {
          const stopped = yield* stoppedTurn({ route: { model: 'claude-code/haiku', account: 'billed', effort: null } })
          assert.match(stopped.reason, /now on another account this thread may use/u)
          const done = yield* settled((yield* followUpOf(stopped.runId)).runId)
          assert.strictEqual(done.state, 'completed', done.reason ?? '')
          yield* wentOnAs(plans, stopped.threadId, 'ok')
        }),
      )
    }),
  )

  live('waits for the account a person picked, although another one has room, and says so', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const plans = yield* plansOf(dirs, { order: ['billed', 'ok'], resetAfter: 600_000 })
      yield* boot(
        dirs,
        plans,
        true,
        Effect.gen(function* () {
          const stopped = yield* stoppedTurn({}, { model: 'claude-code/haiku', account: 'billed', effort: null, pickedBy: 'person' })
          assert.match(stopped.reason, /goes on by itself as soon as billed is refilled/u)
          const parked = yield* followUpOf(stopped.runId, true)
          assert.deepInclude(parked.input, { account: 'billed', accountPickedBy: 'person' })
          assert.include(parked.pendingWait?.reason?.detail ?? '', 'this turn may run only as billed')
        }),
      )
    }),
  )

  live('waits for the refill when no account has room, and then goes on', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const plans = yield* plansOf(dirs, { order: ['billed'], resetAfter: 1_000 })
      yield* boot(
        dirs,
        plans,
        true,
        Effect.gen(function* () {
          const stopped = yield* stoppedTurn()
          const done = yield* settled((yield* followUpOf(stopped.runId)).runId)
          assert.strictEqual(done.state, 'completed', done.reason ?? '')
          assert.include(done.activities.map(activity => activity.name).join(','), 'quota-check:1,quota-reset:1,quota-check:2')
          yield* wentOnAs(plans, stopped.threadId, 'ok')
        }),
      )
    }),
  )

  live('is still waiting for the same refill after a restart', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const plans = yield* plansOf(dirs, { order: ['billed'], resetAfter: 600_000 })
      const before = yield* boot(
        dirs,
        plans,
        true,
        Effect.gen(function* () {
          const stopped = yield* stoppedTurn()
          const parked = yield* followUpOf(stopped.runId, true)
          assert.strictEqual(parked.pendingWait?.until, yield* Ref.get(plans.resetAt))

          return { ...stopped, wait: parked.pendingWait }
        }),
      )
      yield* boot(
        dirs,
        plans,
        true,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const parked = yield* kernel.invoke(runsGet, { runId: followUpId(before.runId) })
          assert.strictEqual(parked.state, 'waiting')
          assert.deepStrictEqual(parked.pendingWait, before.wait)
          assert.strictEqual((yield* kernel.invoke(runsList, { threadId: before.threadId, limit: 10 })).length, 2)
        }),
      )
    }),
  )

  live('stays stopped, and says what to do, when the thread turned auto-retry off', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const plans = yield* plansOf(dirs, { order: ['billed', 'ok'], resetAfter: 600_000 })
      yield* boot(
        dirs,
        plans,
        false,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const stopped = yield* stoppedTurn()
          assert.notMatch(stopped.reason, /goes on by itself/u)
          assert.match(stopped.reason, /call agent\.run again/u)
          assert.strictEqual((yield* kernel.invoke(runsList, { threadId: stopped.threadId, limit: 10 })).length, 1)
        }),
      )
    }),
  )

  // Ten wake turns stopped by a spent plan stayed stopped until somebody wrote to their thread (2026-12-23 to 2026-12-25).
  it.live(
    'goes on by itself when it was started by a background task, and does not do the last message again',
    () =>
      Effect.gen(function* () {
        const home = yield* turnHome
        const plans = yield* plansOf(home.dirs, { order: ['first', 'ok'], resetAfter: 600_000 })
        yield* session(
          { ...home.options, runtimeOptions: { claudeSessions: true, quotaResume: true }, plugins: [threadSettings(), planAccounts(plans)] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadSaying('start a BACKGROUND task')
            const asked = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
            assert.strictEqual(asked.state, 'completed')
            yield* Ref.update(plans.spent, spent => new Set([...spent, 'first']))
            yield* home.endTask
            const runs = yield* eventually('the wake ended', turnsOf(threadId), all =>
              all.some(run => run.runId.startsWith('wake-') && RunStates.isTerminal(run.state)),
            )
            const wake = yield* kernel.invoke(runsGet, { runId: runs.find(run => run.runId.startsWith('wake-'))?.runId ?? '' })
            assert.strictEqual(wake.state, 'failed')
            assert.match(wake.reason ?? '', /plan spent/u)
            assert.match(wake.reason ?? '', /goes on by itself/u)
            const done = yield* settled((yield* followUpOf(wake.runId)).runId)
            assert.strictEqual(done.state, 'completed', done.reason ?? '')
            assert.deepInclude(done.output, { account: 'ok' })
            const messages = yield* messagesOf(threadId)
            assert.strictEqual(countOf(messages, 'echo: start a BACKGROUND task'), 1, 'the answered message is not done twice')
            assert.strictEqual(countOf(messages, 'echo: Your last turn stopped because its account reached its limit'), 1)
            const read = yield* home.read
            assert.strictEqual(new Set(read).size, read.length, 'the CLI read no message twice')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // A real CLI under a real keeper, started twice: as in session-between-turns.system.test.ts.
    90_000,
  )

  // 47ac770bdc9e judged the end of a turn a drive follows instead of launching, and its case is the wake turn's. An
  // ordinary turn attached again after a server restart ends through that same judgement, and no case covered it.
  it.live(
    'goes on by itself when the turn another server left is attached again and its account stops it',
    () =>
      Effect.gen(function* () {
        const home = yield* turnHome
        const plans = yield* plansOf(home.dirs, { order: ['first', 'ok'], resetAfter: 600_000 })
        // Spent while the first server drives the turn: the server that finds the turn again is the one that reads it.
        yield* Ref.update(plans.spent, spent => new Set([...spent, 'first']))
        yield* session(
          { ...home.options, runs: shortLease, runtimeOptions: { claudeSessions: true, quotaResume: true }, plugins: [threadSettings(), planAccounts(plans)] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            // LATE: the CLI reads the message and holds its result, so the turn still runs when its server is killed.
            const threadId = yield* threadSaying('hold LATE while the plan is spent')
            const first = yield* serverProcess({
              ...home.dirs,
              runs: shortLease,
              plugins: [new URL('./fixtures/plan-account.ts', import.meta.url).href],
            })
            yield* first.tell({ _tag: 'ask', threadId, wait: false })
            yield* eventually('the CLI read the message', home.read, read => read.length === 1)
            yield* first.kill
            // This server takes the turn over, finds the keeper the other one left and follows its session: the plan
            // check stops it, so the turn ends on its account's limit as the turn a launched CLI answers does.
            const own = (run: { readonly runId: string }) => !run.runId.startsWith(followUpPrefix)
            const runs = yield* eventually('the turn ended', turnsOf(threadId), all => all.some(run => own(run) && RunStates.isTerminal(run.state)))
            const failed = yield* kernel.invoke(runsGet, { runId: runs.find(own)?.runId ?? '' })
            assert.strictEqual(failed.state, 'failed')
            assert.match(failed.reason ?? '', /plan spent/u)
            assert.match(failed.reason ?? '', /goes on by itself/u)
            // The result the killed CLI held goes out only now, so the stopped turn stays stopped: the follow-up prints it,
            // in the session the turn ran in.
            yield* home.answerLate
            const done = yield* settled((yield* followUpOf(failed.runId)).runId)
            assert.strictEqual(done.state, 'completed', done.reason ?? '')
            assert.deepInclude(done.output, { account: 'ok' })
            // It went on in the session the turn already ran in, never beside it: the second CLI resumes that one.
            const starts = yield* home.starts
            assert.lengthOf(starts, 2, 'one CLI for the turn, one for the follow-up')
            assert.include(starts[1] ?? '', '--resume warm-1')
            // What the person asked is in the thread once, whichever drive read it.
            const asked = (yield* messagesOf(threadId)).filter(message => message.author.kind === 'human')
            assert.lengthOf(asked, 1, "the person's message is in the thread once")
            assert.include(textOf(asked), 'hold LATE while the plan is spent')
          }).pipe(Effect.scoped),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two boots of one home and a real CLI under a real keeper, killed mid-turn: as in reattach.system.test.ts.
    90_000,
  )
})
