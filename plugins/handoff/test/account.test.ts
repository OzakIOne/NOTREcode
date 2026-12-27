import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { agentQueueAdd, agentQueueList } from '@notrecode/agent-loop/queue'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsGet, runsWatch } from '@notrecode/runs'
import { Clock, Effect, FileSystem, Path, Ref, Schedule, Stream } from 'effect'
import { agentExternalAccount, agentExternalAccountFailed, agentExternalRoom, ExternalAccountUnavailable } from '@notrecode/agent-runtime-contracts/accounts'
import { accountsUseForThread, InvalidAccount } from '../../ai-accounts/src/contracts.ts'
import { membersAdd, orgsCreate } from '../../members/src/contracts.ts'
import { handoffList, threadsHandoff } from '../src/index.ts'
import { messagesOf, scratch, session, settled, textsOf, threadWith } from './harness.ts'

/** Spawns the fake Claude Code CLI twice and boots SQLite: the claim is cross-process. */
const timeout = 15_000

const accountPlugin = (input: {
  readonly profiles: string
  readonly pinned: Ref.Ref<Readonly<Record<string, string>>>
  readonly calls: Ref.Ref<ReadonlyArray<string>>
  readonly resetAt: Ref.Ref<number | null>
  readonly refuse?: { readonly message: string; readonly hint: string }
}) =>
  definePlugin({
    id: 'fixture-handoff-accounts',
    version: '1.0.0',
    operations: [accountsUseForThread, agentExternalAccount, agentExternalAccountFailed, agentExternalRoom],
    setup: Effect.succeed([
      contribute(accountsUseForThread).impl({
        name: 'fixture',
        run: request =>
          Effect.gen(function* () {
            yield* Ref.update(input.calls, list => [...list, request.account])
            if (input.refuse !== undefined) return yield* new InvalidAccount({ message: input.refuse.message, hint: input.refuse.hint })
            yield* Ref.update(input.pinned, pinned => ({ ...pinned, [request.thread]: request.account }))

            return { thread: request.thread, kind: 'claude' as const, account: request.account, pinned: true }
          }),
      }),
      contribute(agentExternalAccount).impl({
        name: 'fixture',
        run: request =>
          Effect.gen(function* () {
            const chosen = request.requiredAccount ?? (yield* Ref.get(input.pinned))[request.threadId]
            if (chosen !== undefined) return { account: chosen, environment: { CLAUDE_CONFIG_DIR: `${input.profiles}/${chosen}` } }
            if (request.strictQuota === true) {
              const now = yield* Clock.currentTimeMillis
              const resetAt = (yield* Ref.get(input.resetAt)) ?? now + 600_000
              yield* Ref.set(input.resetAt, resetAt)
              return yield* new ExternalAccountUnavailable({
                agent: request.agent,
                message: `every ${request.agent} account is spent until ${new Date(resetAt).toISOString()}`,
                hint: 'Wait for that reset, or add another account with accounts.add.',
                resetAt,
              })
            }

            return { account: 'exhausted', environment: { CLAUDE_CONFIG_DIR: `${input.profiles}/exhausted` } }
          }),
      }),
      contribute(agentExternalAccountFailed).impl({ name: 'refused', run: () => Effect.succeed({ retry: true }) }),
      contribute(agentExternalRoom).impl({ name: 'room', run: () => Effect.succeed({ waitsUntil: null, proven: false }) }),
    ]),
  })

const followUpOf = (kernel: KernelShape, failedRunId: string) =>
  kernel.invoke(runsGet, { runId: `quota-resume-1-${failedRunId}` }).pipe(
    Effect.filterOrFail(run => run.state === 'waiting'),
    Effect.retry({ schedule: Schedule.spaced('50 millis'), times: 200 }),
  )

const scratchFixture = (refuse?: { readonly message: string; readonly hint: string }) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const profiles = `${dirs.home}/profiles`
    const pinned = yield* Ref.make<Readonly<Record<string, string>>>({})
    const calls = yield* Ref.make<ReadonlyArray<string>>([])
    const resetAt = yield* Ref.make<number | null>(null)
    const plugin = accountPlugin({ profiles, pinned, calls, resetAt, ...(refuse === undefined ? {} : { refuse }) })

    return { dirs, profiles, pinned, calls, resetAt, plugin }
  })

const parkedAfterSpend = (kernel: KernelShape, threadId: string) =>
  Effect.gen(function* () {
    const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
    assert.strictEqual(first.state, 'failed')
    const parked = yield* followUpOf(kernel, first.runId)
    assert.strictEqual(parked.state, 'waiting')

    return parked
  })

describe('threads.handoff with an account', () => {
  it.live(
    'pins the account for the same agent, then runs the retried turn as it and ends the quota-resume wait',
    () =>
      Effect.gen(function* () {
        const fixture = yield* scratchFixture()
        yield* session(
          {
            home: fixture.dirs.home,
            script: () => ({ text: ['handed off answer'] }),
            external: { fakeCli: fixture.dirs.fakeCli, workspace: fixture.dirs.workspace, quotaResume: true },
            plugins: [fixture.plugin],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith(kernel, 'work')
            const parked = yield* parkedAfterSpend(kernel, thread.id)

            const moved = yield* kernel.invoke(threadsHandoff, {
              threadId: thread.id,
              to: { agent: 'claude-code', account: 'ok' },
              mode: 'continue',
            })
            assert.isTrue(moved.started)
            assert.notStrictEqual(moved.runId, parked.runId)
            assert.deepStrictEqual(yield* Ref.get(fixture.pinned), { [thread.id]: 'ok' })
            assert.deepStrictEqual(moved.handoff.to, { agent: 'claude-code', model: null })

            yield* settled(kernel, moved.runId ?? '')
            const run = yield* kernel.invoke(runsGet, { runId: moved.runId ?? '' })
            assert.strictEqual(run.state, 'completed', run.reason ?? '')
            assert.strictEqual((yield* kernel.invoke(runsGet, { runId: parked.runId })).state, 'cancelled')
            const text = textsOf(yield* messagesOf(kernel, thread.id)).join('\n')
            assert.include(text, `profile:${fixture.profiles}/ok`)
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'continue sends the parked message once on the account handed off to',
    () =>
      Effect.gen(function* () {
        const fixture = yield* scratchFixture()
        yield* session(
          {
            home: fixture.dirs.home,
            script: () => ({ text: ['never asked'] }),
            external: { fakeCli: fixture.dirs.fakeCli, workspace: fixture.dirs.workspace, quotaResume: true },
            plugins: [fixture.plugin],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith(kernel, 'work')
            const parked = yield* parkedAfterSpend(kernel, thread.id)
            const moved = yield* kernel.invoke(threadsHandoff, {
              threadId: thread.id,
              to: { agent: 'claude-code', account: 'ok' },
              mode: 'continue',
            })
            assert.isTrue(moved.started)
            yield* settled(kernel, moved.runId ?? '')
            assert.strictEqual((yield* kernel.invoke(runsGet, { runId: parked.runId })).state, 'cancelled')
            const text = textsOf(yield* messagesOf(kernel, thread.id)).join('\n')
            assert.strictEqual(text.split('prompt:work').length - 1, 1)
            assert.include(text, `profile:${fixture.profiles}/ok`)
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'a refused pin changes nothing and names the next step',
    () =>
      Effect.gen(function* () {
        const refuse = {
          message: 'Claude Code runs only as ok-one, so ok was not chosen',
          hint: 'Choose one of those, or change the accounts this agent may use on its page (Agents).',
        }
        const fixture = yield* scratchFixture(refuse)
        yield* session(
          {
            home: fixture.dirs.home,
            script: () => ({ text: ['never asked'] }),
            external: { fakeCli: fixture.dirs.fakeCli, workspace: fixture.dirs.workspace, quotaResume: true },
            plugins: [fixture.plugin],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith(kernel, 'work')
            const parked = yield* parkedAfterSpend(kernel, thread.id)
            const before = yield* messagesOf(kernel, thread.id)

            const refused = yield* Effect.flip(
              kernel.invoke(threadsHandoff, {
                threadId: thread.id,
                to: { agent: 'claude-code', account: 'ok' },
                mode: 'continue',
              }),
            )
            assert.strictEqual(refused._tag, 'HandoffFailure')
            assert.include(refused.message, refuse.message)
            assert.include(refused.hint, 'Agents')
            assert.deepStrictEqual(yield* Ref.get(fixture.calls), ['ok'])
            assert.deepStrictEqual(yield* Ref.get(fixture.pinned), {})
            assert.strictEqual((yield* kernel.invoke(runsGet, { runId: parked.runId })).state, 'waiting')
            assert.deepStrictEqual(yield* messagesOf(kernel, thread.id), before)
            assert.deepStrictEqual((yield* kernel.invoke(handoffList, { threadId: thread.id })).handoffs, [])
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'a message held on a limit is sent once on the account handed off to',
    () =>
      Effect.gen(function* () {
        const fixture = yield* scratchFixture()
        const heldText = 'Then the second thing'
        yield* session(
          {
            home: fixture.dirs.home,
            script: () => ({ text: ['never asked'] }),
            external: { fakeCli: fixture.dirs.fakeCli, workspace: fixture.dirs.workspace, quotaResume: true },
            plugins: [fixture.plugin],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith(kernel, 'work')
            const parked = yield* parkedAfterSpend(kernel, thread.id)
            yield* kernel.invoke(agentQueueAdd, { threadId: thread.id, text: heldText })
            const held = yield* kernel.invoke(agentQueueList, { threadId: thread.id })
            assert.strictEqual(held.held?.runId, parked.runId)
            assert.isTrue(held.held?.limit)
            assert.isNotNull(held.held?.continuesAt)
            assert.deepStrictEqual(
              held.messages.map(message => [message.text, message.state]),
              [[heldText, 'queued']],
            )

            const moved = yield* kernel.invoke(threadsHandoff, {
              threadId: thread.id,
              to: { agent: 'claude-code', account: 'ok' },
              mode: 'continue',
            })
            assert.isTrue(moved.started)
            assert.notStrictEqual(moved.runId, parked.runId)
            // The held message's own turn starts once the handoff turn completes: watch its journal from the start.
            const next = yield* kernel.stream(runsWatch, { threadId: thread.id }).pipe(
              Stream.filter(
                entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed' && entry.runId !== parked.runId && entry.runId !== moved.runId,
              ),
              Stream.runHead,
            )
            assert.isTrue(next._tag === 'Some')
            if (next._tag !== 'Some') return
            yield* settled(kernel, next.value.runId)
            const sent = yield* kernel.invoke(runsGet, { runId: next.value.runId })
            assert.strictEqual(sent.state, 'completed', sent.reason ?? '')
            assert.strictEqual(sent.agent?.account, 'ok')
            const messages = yield* messagesOf(kernel, thread.id)
            const posted = messages.filter(message => message.author.kind === 'human' && textsOf([message]).includes(heldText))
            assert.lengthOf(posted, 1, 'the held message is sent once')
            const text = textsOf(messages).join('\n')
            assert.include(text, `profile:${fixture.profiles}/ok`)
            assert.deepStrictEqual((yield* kernel.invoke(agentQueueList, { threadId: thread.id })).messages, [])
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'an account without an agent keeps the thread’s current agent and pins the account on it',
    () =>
      Effect.gen(function* () {
        const fixture = yield* scratchFixture()
        yield* session(
          { home: fixture.dirs.home, script: () => ({ text: ['reviewer answers'] }), plugins: [fixture.plugin] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith(kernel, 'work')
            yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'reviewer', wait: true })

            const moved = yield* kernel.invoke(threadsHandoff, {
              threadId: thread.id,
              to: { account: 'ok' },
              mode: 'continue',
              run: false,
            })
            assert.deepStrictEqual(moved.handoff.to, { agent: 'reviewer', model: null })
            assert.deepStrictEqual(yield* Ref.get(fixture.pinned), { [thread.id]: 'ok' })
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'without an account, the same handoff leaves the accounts untouched',
    () =>
      Effect.gen(function* () {
        const fixture = yield* scratchFixture()
        yield* session(
          { home: fixture.dirs.home, script: () => ({ text: ['never asked'] }), plugins: [fixture.plugin] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith(kernel, 'work')
            const moved = yield* kernel.invoke(threadsHandoff, {
              threadId: thread.id,
              to: { agent: 'reviewer' },
              mode: 'continue',
              run: false,
            })
            assert.deepStrictEqual(moved.handoff.to, { agent: 'reviewer', model: null })
            assert.deepStrictEqual(yield* Ref.get(fixture.calls), [])
            assert.deepStrictEqual(yield* Ref.get(fixture.pinned), {})
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'refuses a caller without the thread’s queue right, with or without an account',
    () =>
      Effect.gen(function* () {
        const fixture = yield* scratchFixture()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(fixture.dirs.home, { recursive: true })
        yield* fs.writeFileString(path.join(fixture.dirs.home, 'config.json'), JSON.stringify({ sharing: true }))
        yield* session(
          { home: fixture.dirs.home, script: () => ({ text: ['never asked'] }), plugins: [fixture.plugin] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const owner = { participant: { id: 'local', kind: 'human' as const }, scope: {}, correlationId: 'owner' }
            const bob = { participant: { id: 'bob', kind: 'human' as const }, scope: {}, correlationId: 'bob' }
            yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(owner))
            yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'viewer' }).pipe(withInvocation(owner))
            const thread = yield* threadWith(kernel, 'work').pipe(withInvocation(owner))
            for (const to of [{ agent: 'claude-code' }, { agent: 'claude-code', account: 'ok' }, { account: 'ok' }]) {
              const refused = yield* Effect.flip(
                kernel.invoke(threadsHandoff, { threadId: thread.id, to, mode: 'continue', run: false }).pipe(withInvocation(bob)),
              )
              assert.strictEqual(refused._tag, 'OperationDenied')
              assert.include('reason' in refused ? refused.reason : '', 'threads.handoff')
            }
            assert.deepStrictEqual(yield* Ref.get(fixture.calls), [])
            assert.deepStrictEqual(yield* Ref.get(fixture.pinned), {})
            assert.deepStrictEqual((yield* kernel.invoke(handoffList, { threadId: thread.id }).pipe(withInvocation(owner))).handoffs, [])
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )
})
