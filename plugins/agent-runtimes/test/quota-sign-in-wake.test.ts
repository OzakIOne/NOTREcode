import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe } from '@effect/vitest'
import { agentInterrupt, agentRun } from '@notrecode/agent-loop'
import { agentExternalAccount, agentExternalAccountFailed, ExternalAccountUnavailable } from '@notrecode/agent-runtime-contracts/accounts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsGet, runsWatch } from '@notrecode/runs'
import { RunStates } from '@notrecode/runs/contracts'
import { accountsSignedInEvent } from '@notrecode/runtime-contracts/accounts-sign-in'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Clock, ConfigProvider, Effect, Ref, Stream } from 'effect'
import { live, messagesOf, type Scratch, scratch, session, textOf } from './harness.ts'

const timeout = 25_000

const minute = 60_000

/**
 * A stand-in for the accounts plugin behind the seam this package defines. Every account of an agent without room is
 * spent until the reset the case set, which lifts the plan once the clock passes it, as a refreshed reading does; an
 * account of an agent `freed` lists — the one a sign-in just freed — has room at once. A sign-in says nothing about which
 * agent it freed, so `freed` names the agent whose account the sign-in belongs to.
 */
const planAccounts = (input: { readonly profiles: string; readonly reset: Ref.Ref<number>; readonly freed: Ref.Ref<ReadonlyArray<string>> }) =>
  definePlugin({
    id: 'fixture-plan-accounts',
    version: '1.0.0',
    operations: [agentExternalAccount, agentExternalAccountFailed],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'plan',
        run: request =>
          Effect.gen(function* () {
            const resetAt = yield* Ref.get(input.reset)
            if ((yield* Ref.get(input.freed)).includes(request.agent) || (yield* Clock.currentTimeMillis) >= resetAt)
              return { account: `${request.agent}-1`, environment: { CLAUDE_CONFIG_DIR: `${input.profiles}/${request.agent}-1` } }

            return yield* new ExternalAccountUnavailable({
              agent: request.agent,
              message: `the ${request.agent} plan is spent until ${new Date(resetAt).toISOString()}`,
              hint: 'Wait for that reset, or add another account with accounts.add.',
              resetAt,
            })
          }),
      }),
      contribute(agentExternalAccountFailed).impl({ name: 'refused', run: () => Effect.succeed({ retry: true }) }),
    ]),
  })

/** Strict quota is an installation setting, read here as a boot of this home would read it. */
const strictInstallation = (home: string) => ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home, NOTRECODE_EXTERNAL_QUOTA_HOLDS: '1' } })

interface Fixture {
  readonly dirs: Scratch
  /** The reset the seam names, which every case sets before its turn starts. */
  readonly reset: Ref.Ref<number>
  /** The agents whose account a sign-in freed, in the words of the case. */
  readonly freed: Ref.Ref<ReadonlyArray<string>>
}

/** One scratch installation with this case's seam and the fake Claude Code CLI, in strict quota mode. */
const boot = (use: (fixture: Fixture) => Effect.Effect<void, unknown, Kernel | NodeServices.NodeServices>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const reset = yield* Ref.make(Number.MAX_SAFE_INTEGER)
    const freed = yield* Ref.make<ReadonlyArray<string>>([])
    const accounts = planAccounts({ profiles: `${dirs.home}/profiles`, reset, freed })
    yield* session(
      { ...dirs, mode: 'claude', plugins: [accounts] },
      use({ dirs, reset, freed }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, strictInstallation(dirs.home))),
    )
  })

/** The run's own event feed up to its first terminal state, then its detail: no case sleeps on a timer. */
const settled = (runId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.stream(runsWatch, { runId }).pipe(
      Stream.filter(event => event.event._tag === 'Lifecycle' && RunStates.isTerminal(event.event.state)),
      Stream.runHead,
      Effect.andThen(kernel.invoke(runsGet, { runId })),
    ),
  )

/** The run's own event feed up to its next park on `key`, so a case never reads a wait no drive has reached yet. */
const parkedOn = (runId: string, key: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.stream(runsWatch, { runId }).pipe(
      Stream.filter(event => event.event._tag === 'Lifecycle' && event.event.state === 'waiting' && event.event.pendingWait?.key === key),
      Stream.runHead,
      Effect.andThen(kernel.invoke(runsGet, { runId })),
    ),
  )

/** One turn on its own thread, started through `agent.run` exactly as a caller would. */
const startTurn = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'quota wait' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
    const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })

    return { threadId: thread.id, started }
  })

const signedIn = () => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invokeEncoded('runs.signal', { event: accountsSignedInEvent }))

describe.concurrent('a turn parked on a usage reset', () => {
  live(
    'goes on as soon as an account of its agent is signed in, before the reset',
    () =>
      Effect.gen(function* () {
        yield* boot(fixture =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const resetAt = (yield* Clock.currentTimeMillis) + 30 * minute
            yield* Ref.set(fixture.reset, resetAt)
            const { threadId, started } = yield* startTurn('wait for the reset')
            assert.strictEqual(started.state, 'waiting', (yield* kernel.invoke(runsGet, { runId: started.runId })).reason ?? '')
            const parked = yield* kernel.invoke(runsGet, { runId: started.runId })
            // One wait for both: the deadline it was given, and the event a turn parked on a sign-in waits for.
            assert.deepInclude(parked.pendingWait, { key: 'quota-reset:1', kind: 'event', until: resetAt, event: accountsSignedInEvent })
            assert.strictEqual(parked.pendingWait?.reason?.label, 'Quota spent', 'every surface explains the wait')
            assert.notInclude(textOf(yield* messagesOf(threadId)), 'prompt:wait for the reset', 'no CLI process ran while it was spent')

            yield* Ref.set(fixture.freed, ['claude-code'])
            const delivered = yield* signedIn()
            assert.include(JSON.stringify(delivered), started.runId, 'the sign-in wakes the parked turn where it waits')
            const done = yield* settled(started.runId)
            assert.strictEqual(done.state, 'completed', done.reason ?? '')
            assert.strictEqual(done.runId, started.runId, 'the wait resumes the same run, never a second one')
            assert.deepStrictEqual(done.activities.map(activity => activity.name).join(','), 'quota-check:1,quota-reset:1,quota-check:2,external,settle')
            assert.strictEqual(textOf(yield* messagesOf(threadId)).split('prompt:wait for the reset').length - 1, 1, 'one turn process')
          }),
        )
      }),
    timeout,
  )

  live(
    'keeps waiting for its reset when the sign-in freed an account of another agent',
    () =>
      Effect.gen(function* () {
        yield* boot(fixture =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const resetAt = (yield* Clock.currentTimeMillis) + 30 * minute
            yield* Ref.set(fixture.reset, resetAt)
            const { threadId, started } = yield* startTurn('still spent')
            assert.strictEqual(started.state, 'waiting')
            yield* Ref.set(fixture.freed, ['codex'])
            yield* signedIn()
            // The wake frees no account of its agent, so the turn asks again and parks on the same reset, saying why.
            const again = yield* parkedOn(started.runId, 'quota-reset:2')
            assert.strictEqual(again.state, 'waiting')
            assert.strictEqual(again.pendingWait?.until, resetAt, 'the same reset, not another one')
            assert.strictEqual(again.pendingWait?.reason?.label, 'Quota spent')
            assert.notInclude(textOf(yield* messagesOf(threadId)), 'prompt:still spent', 'no CLI process ran while it was spent')
            assert.strictEqual((yield* kernel.invoke(agentInterrupt, { runId: started.runId })).state, 'cancelled')
          }),
        )
      }),
    timeout,
  )

  live(
    'leaves no wait for the reset to wake once a sign-in resumed it, so it is never started twice',
    () =>
      Effect.gen(function* () {
        yield* boot(fixture =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const resetAt = (yield* Clock.currentTimeMillis) + 30 * minute
            yield* Ref.set(fixture.reset, resetAt)
            const { threadId, started } = yield* startTurn('once')
            assert.strictEqual(started.state, 'waiting')
            yield* Ref.set(fixture.freed, ['claude-code'])
            yield* signedIn()
            const done = yield* settled(started.runId)
            assert.strictEqual(done.state, 'completed', done.reason ?? '')
            // The wake ended the one wait that named the reset, so the reset finds nothing parked and starts nothing.
            assert.isNull(done.pendingWait)
            assert.deepStrictEqual(done.activities.map(activity => activity.name).join(','), 'quota-check:1,quota-reset:1,quota-check:2,external,settle')
            assert.strictEqual(textOf(yield* messagesOf(threadId)).split('prompt:once').length - 1, 1, 'one turn process, once')
            // A second wake takes no wait either: the resume left none.
            assert.notInclude(JSON.stringify(yield* signedIn()), started.runId)
            assert.lengthOf((yield* kernel.invoke(runsGet, { runId: started.runId })).activities, done.activities.length)
          }),
        )
      }),
    timeout,
  )

  live(
    'goes on at the reset a sign-in did not free an account for, instead of reading it as still spent',
    () =>
      Effect.gen(function* () {
        yield* boot(fixture =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            // The reset the seam names is seconds away, and its reading lifts the plan once the clock passes it.
            const resetAt = (yield* Clock.currentTimeMillis) + 4_000
            yield* Ref.set(fixture.reset, resetAt)
            const { threadId, started } = yield* startTurn('after the reset')
            assert.strictEqual(started.state, 'waiting', (yield* kernel.invoke(runsGet, { runId: started.runId })).reason ?? '')
            // A sign-in that frees no account with room: the turn asks again and parks on that same reset.
            yield* signedIn()
            const again = yield* parkedOn(started.runId, 'quota-reset:2')
            assert.strictEqual(again.pendingWait?.until, resetAt)
            // The reset passes and the reading has room: the turn goes on there, woken a second time by its own deadline.
            const done = yield* settled(started.runId)
            assert.strictEqual(done.state, 'completed', done.reason ?? '')
            assert.deepStrictEqual(
              done.activities.map(activity => activity.name).join(','),
              'quota-check:1,quota-reset:1,quota-check:2,quota-reset:2,quota-check:3,external,settle',
            )
            assert.strictEqual(textOf(yield* messagesOf(threadId)).split('prompt:after the reset').length - 1, 1)
          }),
        )
      }),
    timeout,
  )
})
