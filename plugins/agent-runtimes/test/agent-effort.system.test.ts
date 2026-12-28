import { assert, describe } from '@effect/vitest'
import { AgentNotFound, agentRun, agentsGet, agentSteer } from '@notrecode/agent-loop'
import type { ThreadModelRoute } from '@notrecode/agent-loop/contracts'
import { agentQueueAdd } from '@notrecode/agent-loop/queue'
import {
  agentExternalAccount,
  agentExternalAccountFailed,
  type ExternalAccountLease,
  ExternalAccountUnavailable,
} from '@notrecode/agent-runtime-contracts/accounts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { runsGet, runsList, runsWatch } from '@notrecode/runs'
import { RunStates } from '@notrecode/runs/contracts'
import { configResolve, type ResolvedSource } from '@notrecode/runtime-contracts/config-resolve'
import type { ReasoningEffort } from '@notrecode/runtime-contracts/reasoning-effort'
import type { RuntimeServices } from '@notrecode/runtime'
import { ExternalTurnInput } from '@notrecode/agent-runtime-contracts/turn'
import { usageThreadRoutes } from '@notrecode/usage/contracts'
import { ModelChanges, messagesSend, messagesWatch, threadsModel } from '@notrecode/threads/contracts'
import { Clock, Effect, Fiber, FileSystem, Option, Queue, Ref, Schedule, Schema, Stream } from 'effect'
import { claudeCodeProtocol, codexProtocol, opencodeProtocol } from '../src/index.ts'
import { detailOf, leasedAs, listing, live, messagesOf, scratch, session, spawns, textOf, threadWith } from './harness.ts'

/**
 * The reasoning effort of a saved agent reaches the CLI that runs it, below what the turn or the thread asks for and
 * above the project's and the installation's setting. Each case reads the argv the fake CLI echoes.
 */

const model = 'claude-code/opus'

const agents = [
  { id: 'claude-medium', harness: 'claude-code', model, reasoningEffort: 'medium' as const },
  { id: 'claude-low', harness: 'claude-code', model: 'claude-code/haiku', reasoningEffort: 'low' as const },
  { id: 'plain-claude', model: 'claude-code/haiku', reasoningEffort: 'low' as const },
  { id: 'plain-effort', reasoningEffort: 'high' as const },
  { id: 'codex-medium', harness: 'codex', model: 'codex/gpt-6.1-sol', reasoningEffort: 'medium' as const },
  { id: 'opencode-medium', harness: 'opencode', model: 'opencode-go/kimi-k3', reasoningEffort: 'medium' as const },
  { id: 'opencode-low', harness: 'opencode', model: 'opencode-go/glm-5', reasoningEffort: 'low' as const },
]

type Layers = Map<string, { readonly value: Schema.Json; readonly source: ResolvedSource }>

/** The settings layers a case writes: `<key>@<thread id>` for one thread, `<key>` below it. */
const fixture = (layers: Layers) =>
  definePlugin({
    id: 'fixture-agent-effort',
    version: '1.0.0',
    operations: [configResolve],
    setup: Effect.succeed([
      contribute(configResolve).impl({
        name: 'layers',
        overrides: ['runtime/live'],
        run: (input, previous) => {
          const layer = layers.get(`${input.key}@${input.threadId}`) ?? layers.get(input.key)
          if (layer !== undefined) return Effect.succeed({ key: input.key, ...layer, apply: 'reconnect' as const, threadScoped: true })
          return Option.match(previous, {
            onNone: () => Effect.succeed({ key: input.key, value: null, source: 'default' as const, apply: 'reconnect' as const, threadScoped: false }),
            onSome: next => next(input),
          })
        },
      }),
    ]),
  })

const withAgents = (
  layers: Layers,
  use: Effect.Effect<void, unknown, Kernel | FileSystem.FileSystem>,
  plugins: ReadonlyArray<Plugin<RuntimeServices>> = [],
  options: { readonly claudeResume?: boolean } = {},
) =>
  Effect.flatMap(scratch, dirs =>
    session(
      {
        ...dirs,
        mode: 'protocols',
        providers: [
          {
            definition: {
              id: 'claude-code',
              description: 'Claude Code, echoing the argv it received.',
              protocol: 'claude-code',
              binary: process.execPath,
              ...(options.claudeResume === undefined ? {} : { resume: options.claudeResume }),
              args: [dirs.fakeCli, '--fake-echo-argv'],
            },
            protocols: [claudeCodeProtocol],
          },
          {
            definition: {
              id: 'codex',
              description: 'Codex, echoing the argv it received.',
              protocol: 'codex',
              binary: process.execPath,
              args: [dirs.fakeCli, '--fake-codex', '--fake-echo-argv'],
            },
            protocols: [codexProtocol],
          },
          {
            definition: {
              id: 'opencode',
              description: 'OpenCode, echoing the argv it received.',
              protocol: 'opencode',
              binary: process.execPath,
              args: [dirs.fakeOpencode, '--fake-echo-argv'],
            },
            protocols: [opencodeProtocol],
          },
        ],
        agentLoop: { agents },
        config: true,
        plugins: [fixture(layers), ...plugins],
      },
      use,
    ),
  )

type Asked = Pick<typeof agentRun.input.Type, 'agent' | 'profile' | 'model' | 'route' | 'reasoningEffort'>

/** Every argv the fake CLI echoed in a text, one per turn, oldest first. */
const argvsIn = (text: string) => [...text.matchAll(/argv:\[([^\]]*)\]/gu)].map(([, argv]) => argv ?? '')

/** The argv the fake CLI echoed in its latest answer on a thread. */
const echoedIn = (threadId: string) =>
  Effect.gen(function* () {
    const text = textOf(yield* messagesOf(threadId))
    const argv = argvsIn(text).at(-1)
    assert.isDefined(argv, `the fake CLI echoed no argv: ${text}`)

    return argv ?? ''
  })

/** The argv of one turn on a new thread; `prepare` writes that thread's own settings first. */
const argvOf = (asked: Asked, prepare: (threadId: string) => void = () => undefined) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const threadId = yield* threadWith('go')
    prepare(threadId)
    const turn = yield* kernel.invoke(agentRun, { threadId, wait: true, ...asked })
    assert.strictEqual(turn.state, 'completed')

    return yield* echoedIn(threadId)
  })

const decodeDelegated = Schema.decodeUnknownEffect(
  Schema.Struct({ children: Schema.NonEmptyArray(Schema.Struct({ threadId: Schema.String, runId: Schema.String })) }),
)

const decodeTurnEffort = Schema.decodeUnknownSync(Schema.Struct({ reasoningEffort: Schema.optionalKey(Schema.String) }))

/** The argv of the child `agent.delegate` starts for one task; called by id, so this package needs no delegation contract. */
const delegatedArgvOf = (task: { readonly agent: string; readonly account: string }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const threadId = yield* threadWith('coordinate')
    const { children } = yield* Effect.flatMap(
      kernel.invokeEncoded('agent.delegate', { threadId, tasks: [{ task: 'count the files', ...task }] }),
      decodeDelegated,
    )
    const [child] = children
    const settled = yield* detailOf(child.runId).pipe(
      Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: run => run.state === 'completed' || run.state === 'failed' }),
    )
    assert.strictEqual(settled.state, 'completed')

    return yield* echoedIn(child.threadId)
  })

const routed = (effort: ReasoningEffort | null): ThreadModelRoute => ({ model, account: null, effort })

/**
 * A stand-in for `@notrecode/ai-accounts`: every ordinary lease names the `exhausted` profile, whose CLI refuses for
 * quota before any output; a strict check is spent until `resetAfter` milliseconds from when it is asked, then leases
 * `ok`.
 */
const quotaAccounts = (resetAfter: number) =>
  definePlugin({
    id: 'fixture-agent-effort-quota-accounts',
    version: '1.0.0',
    operations: [agentExternalAccount, agentExternalAccountFailed],
    setup: Effect.gen(function* () {
      const strictChecks = yield* Ref.make(0)

      return [
        contribute(agentExternalAccount).impl({
          name: 'spent',
          run: request =>
            Effect.gen(function* () {
              const lease = (account: string): ExternalAccountLease => ({ account, environment: { CLAUDE_CONFIG_DIR: `profiles/${account}` } })
              if (request.requiredAccount !== undefined) return lease(request.requiredAccount)
              if (request.strictQuota === true) {
                const checks = yield* Ref.updateAndGet(strictChecks, count => count + 1)
                if (checks > 1) return lease('ok')
                const resetAt = (yield* Clock.currentTimeMillis) + resetAfter
                return yield* new ExternalAccountUnavailable({
                  agent: request.agent,
                  message: `every ${request.agent} account is spent until ${new Date(resetAt).toISOString()}`,
                  hint: 'Wait for that reset, or add another account with accounts.add.',
                  resetAt,
                })
              }
              if (request.exclude.includes('exhausted'))
                return yield* new ExternalAccountUnavailable({
                  agent: request.agent,
                  message: 'every account refused: exhausted',
                  hint: 'Add another account.',
                })

              return lease('exhausted')
            }),
        }),
        contribute(agentExternalAccountFailed).impl({ name: 'refused', run: () => Effect.succeed({ retry: true }) }),
      ]
    }),
  })

/** Refuses `agents.get` for one saved agent once `removed` is true, as a saved agent deleted after a turn ran. */
const deletedAgent = (removed: Ref.Ref<boolean>, id: string) =>
  definePlugin({
    id: 'fixture-deleted-agent',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(agentsGet).around({
        name: 'deleted',
        band: 'policy',
        wrap: next => input =>
          Effect.gen(function* () {
            if (input.id === id && (yield* Ref.get(removed)))
              return yield* new AgentNotFound({ agent: id, known: [], hint: 'The saved agent was deleted for this test.' })

            return yield* next(input)
          }),
      }),
    ]),
  })

const settled = (runId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.stream(runsWatch, { runId }).pipe(
      Stream.filter(event => event.event._tag === 'Lifecycle' && RunStates.isTerminal(event.event.state)),
      Stream.runHead,
      Effect.andThen(kernel.invoke(runsGet, { runId })),
    ),
  )

describe.concurrent('the effort of a saved agent on an external CLI', () => {
  live(
    'the running model and effort follow the CLI and the queued turn in the journal and route history',
    () =>
      Effect.gen(function* () {
        const layers: Layers = new Map()
        const posted = yield* Queue.unbounded<void>()
        const release = yield* Queue.unbounded<void>()
        const pause = definePlugin({
          id: 'fixture-hold-answer',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(messagesSend).around({
              name: 'hold-echo',
              wrap: next => input =>
                Effect.gen(function* () {
                  const result = yield* next(input)
                  if (input.parts.some(part => part._tag === 'Text' && part.text.includes('argv:['))) {
                    yield* Queue.offer(posted, undefined)
                    yield* Queue.take(release)
                  }

                  return result
                }),
            }),
          ]),
        })
        yield* withAgents(
          layers,
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('first')
            const route = { model: 'codex/gpt-5-codex', account: null }
            const first = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', route: { ...route, effort: 'high' } })
            for (const effort of ['high', 'low'] as const) {
              yield* Queue.take(posted)
              const turns = yield* kernel.invoke(runsList, { threadId, kind: 'agent.external.codex', limit: 2 })
              const runId = turns.find(turn => !RunStates.isTerminal(turn.state))?.runId
              assert.isDefined(runId)
              if (effort === 'high') assert.strictEqual(runId, first.runId)
              else assert.notStrictEqual(runId, first.runId)
              const row = yield* detailOf(runId)
              assert.isFalse(RunStates.isTerminal(row.state))
              const input = yield* Schema.decodeUnknownEffect(ExternalTurnInput)(row.input)
              assert.strictEqual(input.reasoningEffort, effort)
              assert.strictEqual(input.model ?? input.selectedModel, route.model)
              const argv = yield* echoedIn(threadId)
              assert.include(argv, '--model gpt-5-codex')
              assert.include(argv, `model_reasoning_effort="${effort}"`)
              const messages = yield* messagesOf(threadId)
              const shown = ModelChanges.currentOf(messages, runId)
              assert.deepStrictEqual(shown, { provider: 'codex', model: 'gpt-5-codex', effort })
              assert.deepStrictEqual((yield* kernel.invoke(threadsModel, { thread: threadId })).current, shown)
              if (effort === 'high') {
                layers.set(`agent-loop.modelRoute@${threadId}`, { value: { ...route, effort: 'low' }, source: 'thread' })
                yield* kernel.invoke(agentQueueAdd, { threadId, text: 'second' })
                assert.deepStrictEqual(ModelChanges.currentOf(yield* messagesOf(threadId), runId), shown)
                assert.deepStrictEqual((yield* kernel.invoke(threadsModel, { thread: threadId })).current, shown)
              }
              yield* Queue.offer(release, undefined)
              assert.strictEqual((yield* settled(runId)).state, 'completed')
            }
            const history = ModelChanges.changesOf(yield* messagesOf(threadId))
            assert.deepStrictEqual(
              history.map(change => change.to.effort),
              ['high', 'low'],
            )
            const { routes } = yield* kernel.invoke(usageThreadRoutes, { threadId })
            assert.deepStrictEqual(
              routes.map(entry => [entry.model, entry.effort]),
              [
                [route.model, 'low'],
                [route.model, 'high'],
              ],
            )
          }),
          [pause],
        )
      }),
    spawns(2),
  )

  live(
    'reaches the CLI when a turn starts on the agent, for Claude Code and for Codex',
    () =>
      withAgents(
        new Map(),
        Effect.gen(function* () {
          assert.include(yield* argvOf({ agent: 'claude-medium' }), '--effort medium')
          assert.include(yield* argvOf({ agent: 'codex-medium' }), 'model_reasoning_effort="medium"')
        }),
      ),
    spawns(2),
  )

  live(
    'reaches OpenCode as the variant of its model',
    () =>
      withAgents(
        new Map(),
        Effect.asVoid(Effect.map(argvOf({ agent: 'opencode-medium' }), argv => assert.include(argv, '--model opencode-go/kimi-k3#medium'))),
        [listing({ 'opencode-go/kimi-k3': ['low', 'medium', 'high'] })],
      ),
    spawns(1),
  )

  live(
    'reaches a subagent delegated to that agent on a named account',
    () =>
      withAgents(
        new Map(),
        Effect.asVoid(Effect.map(delegatedArgvOf({ agent: 'claude-medium', account: 'spare' }), argv => assert.include(argv, '--effort medium'))),
        [leasedAs('spare')],
      ),
    spawns(1),
  )

  live(
    'still applies to the next message on the thread, which names no agent',
    () =>
      withAgents(
        new Map(),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium', wait: true })
          const next = yield* kernel.invoke(agentRun, { threadId, message: { parts: [{ _tag: 'Text', text: 'second' }] }, wait: true })
          assert.strictEqual(next.state, 'completed')
          const argvs = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(argvs, 2)
          assert.include(argvs[1], '--resume sess-1', 'the second turn continues the CLI session')
          assert.include(argvs[1], '--effort medium')
        }),
      ),
    spawns(2),
  )

  live(
    'still applies to the turn that answers a message posted while the agent worked',
    () =>
      withAgents(
        new Map(),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const fs = yield* FileSystem.FileSystem
          const gate = `${yield* fs.makeTempDirectoryScoped()}/gate`
          const threadId = yield* threadWith(`first wait-for:${gate}`)
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium' })
          yield* fs.exists(`${gate}.started`).pipe(Effect.filterOrFail(Boolean), Effect.retry(Schedule.spaced('20 millis')))
          const joined = yield* kernel.invoke(agentRun, { threadId, message: { parts: [{ _tag: 'Text', text: 'second' }] } })
          assert.deepInclude(joined, { runId: first.runId, started: false })
          yield* fs.writeFileString(gate, '')
          yield* kernel.stream(messagesWatch, { thread: threadId }).pipe(
            Stream.filter(event => textOf(event._tag === 'Delta' ? [event.message] : event.messages).includes('prompt:second')),
            Stream.runHead,
          )
          assert.include(yield* echoedIn(threadId), '--effort medium')
        }).pipe(Effect.scoped),
      ),
    spawns(2),
  )

  live(
    'keeps the saved agent effort when a message steered to an ended turn starts a new run',
    () =>
      withAgents(
        new Map(),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium', wait: true })
          assert.strictEqual(first.state, 'completed')
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          const answered = yield* settled(steer.runId)
          assert.strictEqual(answered.state, 'completed', answered.reason ?? '')
          const argvs = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(argvs, 2)
          assert.include(argvs[1], '--effort medium')
        }),
      ),
    spawns(2),
  )

  live(
    'refuses a steer on an ended turn when its saved agent was deleted, keeping the message for the agent chosen',
    () =>
      Effect.gen(function* () {
        const removed = yield* Ref.make(false)
        const layers: Layers = new Map()
        yield* withAgents(
          layers,
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('first')
            const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium', wait: true })
            assert.strictEqual(first.state, 'completed')
            yield* Ref.set(removed, true)
            const refused = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' }).pipe(Effect.flip)
            assert.strictEqual(refused._tag, 'AgentLoopFailure')
            if (refused._tag !== 'AgentLoopFailure') return
            assert.strictEqual(
              refused.message,
              'the agent claude-medium of this thread was deleted, so the turn was not started. Choose another agent for this thread',
            )
            assert.strictEqual(
              refused.hint,
              "Pick one in the composer's agent select. Messages already in the thread are read by the next turn; a queued message goes out with Send now.",
            )
            assert.strictEqual(refused.refusal, 'saved-agent')
            const kept = textOf(yield* messagesOf(threadId))
            assert.strictEqual(kept.split('and a follow-up').length - 1, 1, 'the steering text is in the thread once')
            layers.set(`agent-loop.agent@${threadId}`, { value: 'claude-low', source: 'thread' })
            const answered = yield* kernel.invoke(agentRun, { threadId, wait: true })
            assert.strictEqual(answered.state, 'completed')
            const answeredText = textOf(yield* messagesOf(threadId))
            assert.include(answeredText, 'prompt:and a follow-up', 'the chosen agent answered the steering text')
            const argvs = argvsIn(answeredText)
            assert.lengthOf(argvs, 2)
            assert.include(argvs[1], '--effort low', 'the chosen agent ran the turn')
            assert.notInclude(argvs[1], '--effort medium', 'the deleted saved agent profile was dropped')
          }),
          [deletedAgent(removed, 'claude-medium')],
        )
      }),
    spawns(2),
  )

  live(
    'runs a steer on an ended turn as the saved agent the thread switched to',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium', wait: true })
          assert.strictEqual(first.state, 'completed')
          layers.set(`agent-loop.agent@${threadId}`, { value: 'claude-low', source: 'thread' })
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          const answered = yield* settled(steer.runId)
          assert.strictEqual(answered.state, 'completed', answered.reason ?? '')
          const argvs = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(argvs, 2)
          assert.include(argvs[1], '--effort low', 'the steer ran as the agent the thread switched to')
          assert.include(argvs[1], '--model haiku', 'the steer ran the switched agent model')
          assert.notInclude(argvs[1], '--effort medium')
          assert.notInclude(argvs[1], '--model opus')
        }),
      )
    },
    spawns(2),
  )

  live(
    'runs a steer after a switch to a no-harness agent with a model on this CLI',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium', wait: true })
          assert.strictEqual(first.state, 'completed')
          layers.set(`agent-loop.agent@${threadId}`, { value: 'plain-claude', source: 'thread' })
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          const answered = yield* settled(steer.runId)
          assert.strictEqual(answered.state, 'completed', answered.reason ?? '')
          const argvs = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(argvs, 2)
          assert.include(argvs[1], '--model haiku', 'the no-harness agent model on this CLI rode on the steer')
          assert.include(argvs[1], '--effort low')
        }),
      )
    },
    spawns(2),
  )

  live(
    'keeps the ended turn model after a switch to an agent with only an effort',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium', wait: true })
          assert.strictEqual(first.state, 'completed')
          layers.set(`agent-loop.agent@${threadId}`, { value: 'plain-effort', source: 'thread' })
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          const answered = yield* settled(steer.runId)
          assert.strictEqual(answered.state, 'completed', answered.reason ?? '')
          const argvs = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(argvs, 2)
          assert.include(argvs[1], '--model opus', 'the ended turn model survived the switch')
          assert.include(argvs[1], '--effort high')
        }),
        [],
        { claudeResume: false },
      )
    },
    spawns(2),
  )

  live(
    'runs a steer after a switch to a no-harness agent on the thread own model',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium', wait: true })
          assert.strictEqual(first.state, 'completed')
          layers.set(`agent-loop.agent@${threadId}`, { value: 'plain-claude', source: 'thread' })
          layers.set(`agent-loop.defaultModel@${threadId}`, { value: 'claude-code/sonnet', source: 'thread' })
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          const answered = yield* settled(steer.runId)
          assert.strictEqual(answered.state, 'completed', answered.reason ?? '')
          const argvs = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(argvs, 2)
          assert.include(argvs[1], '--model sonnet', 'the thread own model applies to the steer')
          assert.notInclude(argvs[1], '--model haiku')
          assert.notInclude(argvs[1], '--model opus')
          assert.include(argvs[1], '--effort low')
        }),
      )
    },
    spawns(2),
  )

  live(
    'runs a second steer on the thread model set since the first',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium', wait: true })
          assert.strictEqual(first.state, 'completed')
          layers.set(`agent-loop.agent@${threadId}`, { value: 'plain-effort', source: 'thread' })
          layers.set(`agent-loop.defaultModel@${threadId}`, { value: 'claude-code/sonnet', source: 'thread' })
          const steered = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steered, { delivered: 'new-run', mode: 'next-step' })
          const second = yield* settled(steered.runId)
          assert.strictEqual(second.state, 'completed', second.reason ?? '')
          const before = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(before, 2)
          assert.include(before[1], '--model sonnet')
          assert.include(before[1], '--effort high')

          layers.set(`agent-loop.defaultModel@${threadId}`, { value: 'claude-code/opus', source: 'thread' })
          const again = yield* kernel.invoke(agentSteer, { runId: steered.runId, text: 'and once more' })
          assert.deepInclude(again, { delivered: 'new-run', mode: 'next-step' })
          const third = yield* settled(again.runId)
          assert.strictEqual(third.state, 'completed', third.reason ?? '')
          const after = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(after, 3)
          assert.include(after[2], '--model opus', 'the thread model set after the first steer applies')
        }),
      )
    },
    spawns(3),
  )

  live(
    'runs a steer on the thread own model when the stored route is another CLI',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium', wait: true })
          assert.strictEqual(first.state, 'completed')
          layers.set(`agent-loop.agent@${threadId}`, { value: 'plain-effort', source: 'thread' })
          layers.set(`agent-loop.modelRoute@${threadId}`, {
            value: { model: 'codex/gpt-6.1-sol', account: null, effort: null },
            source: 'thread',
          })
          layers.set(`agent-loop.defaultModel@${threadId}`, { value: 'claude-code/sonnet', source: 'thread' })
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          const answered = yield* settled(steer.runId)
          assert.strictEqual(answered.state, 'completed', answered.reason ?? '')
          const argvs = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(argvs, 2)
          assert.include(argvs[1], '--model sonnet', 'the thread own model applies when the stored route is another CLI')
          assert.include(argvs[1], '--effort high')
          assert.notInclude(argvs[1], 'codex/gpt-6.1-sol')
        }),
      )
    },
    spawns(2),
  )

  live(
    'runs a steer on the ended model when the thread model is another CLI on OpenCode',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode-medium', wait: true })
          assert.strictEqual(first.state, 'completed')
          layers.set(`agent-loop.agent@${threadId}`, { value: 'plain-effort', source: 'thread' })
          layers.set(`agent-loop.defaultModel@${threadId}`, { value: 'claude-code/sonnet', source: 'thread' })
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          const answered = yield* settled(steer.runId)
          assert.strictEqual(answered.state, 'completed', answered.reason ?? '')
          const argvs = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(argvs, 2)
          assert.include(argvs[1], '--model opencode-go/kimi-k3#high', 'the ended OpenCode model survived another CLI model')
          assert.notInclude(argvs[1], 'claude-code/sonnet')
        }),
        [listing({ 'opencode-go/kimi-k3': ['low', 'medium', 'high'] })],
      )
    },
    spawns(2),
  )

  live(
    'runs a steer on an ended turn on the stored thread route model after a switch',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium', wait: true })
          assert.strictEqual(first.state, 'completed')
          layers.set(`agent-loop.agent@${threadId}`, { value: 'claude-low', source: 'thread' })
          layers.set(`agent-loop.modelRoute@${threadId}`, {
            value: { model: 'claude-code/sonnet', account: null, effort: null },
            source: 'thread',
          })
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          const answered = yield* settled(steer.runId)
          assert.strictEqual(answered.state, 'completed', answered.reason ?? '')
          const argvs = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(argvs, 2)
          assert.include(argvs[1], '--model sonnet', 'the stored route model applies to the switched agent')
          assert.notInclude(argvs[1], '--model haiku')
          assert.include(argvs[1], '--effort low')
        }),
      )
    },
    spawns(2),
  )

  live(
    'runs a steer on an ended OpenCode turn on the switched agent model on its CLI',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode-medium', wait: true })
          assert.strictEqual(first.state, 'completed')
          layers.set(`agent-loop.agent@${threadId}`, { value: 'opencode-low', source: 'thread' })
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          const answered = yield* settled(steer.runId)
          assert.strictEqual(answered.state, 'completed', answered.reason ?? '')
          const argvs = argvsIn(textOf(yield* messagesOf(threadId)))
          assert.lengthOf(argvs, 2)
          assert.include(argvs[1], '--model opencode-go/glm-5#low', 'the steer ran the switched OpenCode agent model')
          assert.notInclude(argvs[1], 'opencode-go/kimi-k3')
        }),
        [listing({ 'opencode-go/kimi-k3': ['low', 'medium', 'high'], 'opencode-go/glm-5': ['low', 'medium', 'high'] })],
      )
    },
    spawns(2),
  )

  live(
    'still applies under a route that names a model and no effort, as a delegation to a named account sends',
    () =>
      withAgents(
        new Map(),
        Effect.asVoid(Effect.map(argvOf({ agent: 'claude-medium', route: routed(null) }), argv => assert.include(argv, '--effort medium'))),
      ),
    spawns(1),
  )

  live(
    'gives way to an effort named for the turn, picked with the route, or set on the thread',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          assert.include(yield* argvOf({ agent: 'claude-medium', reasoningEffort: 'low' }), '--effort low')
          assert.include(yield* argvOf({ agent: 'claude-medium', route: routed('high') }), '--effort high')
          assert.include(yield* argvOf({ agent: 'claude-medium', route: routed('high'), reasoningEffort: 'low' }), '--effort low')
          const onThread = (key: string, value: Schema.Json) => (threadId: string) => layers.set(`${key}@${threadId}`, { value, source: 'thread' })
          assert.include(yield* argvOf({ agent: 'claude-medium' }, onThread('agent-loop.reasoningEffort', 'high')), '--effort high')
          assert.include(yield* argvOf({ agent: 'claude-medium' }, onThread('agent-loop.modelRoute', routed('high'))), '--effort high')
        }),
      )
    },
    spawns(5),
  )

  live(
    'leaves the installation setting off a route that names no effort',
    () =>
      withAgents(
        new Map([['agent-loop.reasoningEffort', { value: 'high', source: 'installation' }]]),
        Effect.asVoid(Effect.map(argvOf({ agent: 'claude-code', route: routed(null) }), argv => assert.notInclude(argv, '--effort'))),
      ),
    spawns(1),
  )

  live(
    'keeps the saved agent effort under a route that names no effort, above the installation setting',
    () =>
      withAgents(
        new Map([['agent-loop.reasoningEffort', { value: 'high', source: 'installation' }]]),
        Effect.asVoid(Effect.map(argvOf({ agent: 'claude-medium', route: routed(null) }), argv => assert.include(argv, '--effort medium'))),
      ),
    spawns(1),
  )

  live(
    'runs the follow-up after a spent plan at the effort the thread route holds by then',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const route = (effort: ReasoningEffort): ThreadModelRoute => ({ model, account: null, effort })
          layers.set(`agent-runtimes.quotaResume@${threadId}`, { value: true, source: 'thread' })
          layers.set(`agent-loop.modelRoute@${threadId}`, { value: route('high'), source: 'thread' })
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
          layers.set(`agent-loop.modelRoute@${threadId}`, { value: route('low'), source: 'thread' })
          const failed = yield* settled(started.runId)
          assert.strictEqual(failed.state, 'failed')
          assert.strictEqual(decodeTurnEffort(failed.input).reasoningEffort, 'high')
          const followUp = yield* settled(`quota-resume-1-${started.runId}`)
          assert.strictEqual(followUp.state, 'completed', followUp.reason ?? '')
          assert.include(yield* echoedIn(threadId), '--effort low')
        }),
        [quotaAccounts(500)],
      )
    },
    spawns(2),
  )

  live(
    "runs the follow-up after a spent plan at the saved agent's effort when the route's effort is cleared while it waits",
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          layers.set(`agent-runtimes.quotaResume@${threadId}`, { value: true, source: 'thread' })
          layers.set(`agent-loop.modelRoute@${threadId}`, { value: routed('high'), source: 'thread' })
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-medium' })
          layers.set(`agent-loop.modelRoute@${threadId}`, { value: routed(null), source: 'thread' })
          const failed = yield* settled(started.runId)
          assert.strictEqual(failed.state, 'failed')
          assert.strictEqual(decodeTurnEffort(failed.input).reasoningEffort, 'high')
          const followUp = yield* settled(`quota-resume-1-${started.runId}`)
          assert.strictEqual(followUp.state, 'completed', followUp.reason ?? '')
          assert.include(yield* echoedIn(threadId), '--effort medium')
        }),
        [quotaAccounts(500)],
      )
    },
    spawns(2),
  )

  live(
    'runs the follow-up after a spent plan at the effort the caller named over another on the route',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          layers.set(`agent-runtimes.quotaResume@${threadId}`, { value: true, source: 'thread' })
          layers.set(`agent-loop.modelRoute@${threadId}`, { value: routed('high'), source: 'thread' })
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', reasoningEffort: 'low' })
          const failed = yield* settled(started.runId)
          assert.strictEqual(failed.state, 'failed')
          assert.strictEqual(decodeTurnEffort(failed.input).reasoningEffort, 'low')
          const followUp = yield* settled(`quota-resume-1-${started.runId}`)
          assert.strictEqual(followUp.state, 'completed', followUp.reason ?? '')
          assert.include(yield* echoedIn(threadId), '--effort low')
        }),
        [quotaAccounts(500)],
      )
    },
    spawns(2),
  )

  live(
    'runs the follow-up after a spent plan at the effort of a route the caller named for one turn',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          layers.set(`agent-runtimes.quotaResume@${threadId}`, { value: true, source: 'thread' })
          const started = yield* kernel.invoke(agentRun, {
            threadId,
            agent: 'claude-code',
            profile: 'claude-medium',
            route: routed('high'),
          })
          const failed = yield* settled(started.runId)
          assert.strictEqual(failed.state, 'failed')
          assert.strictEqual(decodeTurnEffort(failed.input).reasoningEffort, 'high')
          const followUp = yield* settled(`quota-resume-1-${started.runId}`)
          assert.strictEqual(followUp.state, 'completed', followUp.reason ?? '')
          assert.include(yield* echoedIn(threadId), '--effort high')
        }),
        [quotaAccounts(500)],
      )
    },
    spawns(2),
  )

  live(
    'runs the follow-up after a spent plan at the stored route effort when the call repeated that route',
    () => {
      const layers: Layers = new Map()
      return withAgents(
        layers,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          layers.set(`agent-runtimes.quotaResume@${threadId}`, { value: true, source: 'thread' })
          layers.set(`agent-loop.modelRoute@${threadId}`, { value: routed('high'), source: 'thread' })
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', route: routed('high') })
          layers.set(`agent-loop.modelRoute@${threadId}`, { value: routed('low'), source: 'thread' })
          const failed = yield* settled(started.runId)
          assert.strictEqual(failed.state, 'failed')
          assert.strictEqual(decodeTurnEffort(failed.input).reasoningEffort, 'high')
          const followUp = yield* settled(`quota-resume-1-${started.runId}`)
          assert.strictEqual(followUp.state, 'completed', followUp.reason ?? '')
          assert.include(yield* echoedIn(threadId), '--effort low')
        }),
        [quotaAccounts(500)],
      )
    },
    spawns(2),
  )

  for (const source of ['project', 'installation'] as const)
    live(
      `stays ahead of the ${source} setting, which still applies to a turn with no agent effort`,
      () =>
        withAgents(
          new Map([['agent-loop.reasoningEffort', { value: 'high', source }]]),
          Effect.gen(function* () {
            assert.include(yield* argvOf({ agent: 'claude-medium' }), '--effort medium')
            assert.include(yield* argvOf({ agent: 'claude-code' }), '--effort high')
          }),
        ),
      spawns(2),
    )

  live(
    'keeps a saved Vibe agent when a queued message with an attachment starts the next turn, whose CLI resumes its session',
    () =>
      Effect.flatMap(scratch, dirs =>
        session(
          {
            ...dirs,
            mode: 'vibe',
            config: true,
            agentLoop: { agents: [{ id: 'vibe-medium', harness: 'vibe', model: 'vibe/thinker', reasoningEffort: 'medium' as const }] },
            plugins: [listing({ thinker: ['off', 'medium', 'high'] })],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('first')
            const opened = yield* kernel.invoke(agentRun, { threadId, agent: 'vibe-medium', wait: true })
            assert.strictEqual(opened.state, 'completed')
            const answered = yield* Effect.forkChild(
              kernel.stream(runsWatch, { fromNow: true }).pipe(
                Stream.filter(entry => entry.runId !== opened.runId && entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
                Stream.runHead,
              ),
              { startImmediately: true },
            )
            const picture = { _tag: 'AttachmentRef' as const, uri: 'fixture://queue-effort/shot.png', mediaType: 'image/png', name: 'shot.png', size: 70 }
            yield* kernel.invoke(agentQueueAdd, { threadId, text: 'look at this', attachments: [picture] })
            yield* Fiber.join(answered)
            const text = textOf(yield* messagesOf(threadId))
            assert.include(text, 'prompt:first resume:none model:thinker thinking:medium')
            assert.include(text, 'resume:vibe-sess-1 model:none thinking:none')
            assert.strictEqual(text.split('resume:none').length - 1, 1, 'the next turn resumed the session instead of opening a new one')
          }),
        ),
      ),
    spawns(2),
  )
})
