import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet, configUnset } from '@notrecode/config/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { defineProvider } from '@notrecode/models'
import { modelsRouteGet, modelsRouteSet } from '@notrecode/models/picker-contracts'
import { modelsUnserved } from '@notrecode/models/contracts/serving'
import { configResolve } from '@notrecode/runtime-contracts/config-resolve'
import { runsList } from '@notrecode/runs'
import { messagesSend, modelChangePartKind, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Ref, type Scope } from 'effect'
import { type AgentInfo, type AgentLoopSettings, agentRun, agentsList } from '../src/index.ts'
import type { ThreadModelRoute } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

/**
 * Ask a41krges: a thread with no saved model (one an agent started) goes on with the model it last answered on, on the
 * page, in a side chat and in a turn nobody names a model for. Only then comes "Use for new threads". Nothing is saved
 * on the thread, so one that moves to another model is followed by itself.
 */

const routeKey = 'agent-loop.modelRoute'
const newThreads: ThreadModelRoute = { model: 'scripted/default', account: null, effort: null }

/** A turn nobody at a keyboard starts: a goal round, a trigger, a notice. */
const automation: Invocation = { participant: { id: 'trigger:nightly', kind: 'automation' }, scope: {}, correlationId: 'last-model-route' }

/** A provider whose own list is complete: what it no longer lists is retired. */
const hosted = defineProvider({
  id: 'hosted',
  version: '1.0.0',
  needsAccount: false,
  completeList: true,
  catalog: [{ name: 'current' }],
  listModels: () => Effect.succeed([{ name: 'current' }]),
  languageModel: () => Effect.die('the hosted fixture is never called'),
})

/** A provider whose every call fails: its turn ends without an answer. */
const failing = defineProvider({
  id: 'failing',
  version: '1.0.0',
  needsAccount: false,
  catalog: [{ name: 'current' }],
  listModels: () => Effect.succeed([{ name: 'current' }]),
  languageModel: () => Effect.die('the failing fixture never answers'),
})

const claude: AgentInfo = {
  id: 'claude-code',
  description: 'A fixture CLI served by its own plugin.',
  model: null,
  systemPrompt: '',
  tools: [],
  approvalMode: 'inherit',
  maxSteps: 50,
  isDefault: false,
  external: true,
}

interface Cli {
  readonly runs: Ref.Ref<ReadonlyArray<ThreadModelRoute | string | undefined>>
  /** Models no account here may run any more: left out of the allow-list, or their account is off. */
  readonly refused?: ReadonlyArray<string>
  readonly enabled?: boolean
}

/** A CLI as a plugin contributes it: its row in the agents list, its turns, and the models its accounts may not run. */
const cliPlugin = (cli: Cli) =>
  definePlugin({
    id: 'fixture-cli',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(agentsList).finalize({
        name: 'fixture-cli',
        map: agents => Effect.succeed([...agents, cli.enabled === undefined ? claude : { ...claude, enabled: cli.enabled }]),
      }),
      contribute(modelsUnserved).finalize({
        name: 'fixture-cli',
        map: (unserved, { model }) =>
          Effect.succeed(
            cli.refused?.includes(model) === true
              ? { provider: 'claude-code', message: `${model} is not allowed here`, hint: 'Pick another model.' }
              : unserved,
          ),
      }),
      contribute(agentRun).impl({
        name: 'fixture-cli',
        strength: 'normal',
        match: { keys: ['claude-code'] },
        run: input =>
          Ref.update(cli.runs, runs => [...runs, input.route ?? input.model]).pipe(
            Effect.as({ runId: 'fixture-cli-run', started: true, state: 'queued' as const }),
          ),
      }),
    ]),
  })

/** Every test boots the real local runtime (SQLite, the built-ins, config): over 2 s at load 30. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 20_000)

/** An installation whose "Use for new threads" is `scripted/default`, with one CLI beside the native loop. */
const installed = <E>(
  options: { readonly cli?: Omit<Cli, 'runs'>; readonly agentLoop?: AgentLoopSettings; readonly turns?: number },
  use: (runs: Cli['runs']) => Effect.Effect<void, E, Kernel>,
) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const runs: Cli['runs'] = yield* Ref.make<ReadonlyArray<ThreadModelRoute | string | undefined>>([])
    yield* session(
      {
        home: dirs.home,
        workspace: dirs.workspace,
        config: true,
        agentLoop: options.agentLoop ?? {},
        turns: Array.from({ length: options.turns ?? 0 }, () => ({ text: ['ok'] })),
        plugins: [cliPlugin({ ...options.cli, runs }), hosted, failing],
      },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* kernel.invoke(configSet, { key: routeKey, value: { ...newThreads }, scope: 'installation' })
        yield* use(runs)
      }),
    )
  })

/** A thread holding one person's message and nothing picked for it. */
const prompted = Effect.gen(function* () {
  const kernel = yield* Kernel
  const thread = yield* kernel.invoke(threadsCreate, { title: 'started by an agent' })
  yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'say ok' }] })

  return thread.id
})

interface Answered {
  readonly model: string
  readonly provider: string
  readonly effort: string | null
}

/** Records what every runtime records in a thread when an answer came from a model. */
const answeredOn = Effect.fnUntraced(function* (thread: string, to: Answered) {
  const kernel = yield* Kernel
  const data = { from: null, to: { ...to }, reason: 'initial', by: null, detail: null, runId: null }
  yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Extension', kind: modelChangePartKind, data }] })
})

/** Records an answer on a model nobody chose: the one asked for failed. */
const fellBack = Effect.fnUntraced(function* (thread: string, from: Answered, to: Answered) {
  const kernel = yield* Kernel
  const data = { from: { ...from }, to: { ...to }, reason: 'failover', by: null, detail: 'the model asked for failed', runId: null }
  yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Extension', kind: modelChangePartKind, data }] })
})

const routeOf = (thread: string) => Effect.flatMap(Kernel, kernel => kernel.invoke(modelsRouteGet, { target: { _tag: 'Thread', thread } }))

const savedOn = Effect.fnUntraced(function* (thread: string) {
  const kernel = yield* Kernel
  const resolved = yield* kernel.invoke(configResolve, { key: routeKey, threadId: thread })

  return resolved.source === 'thread' ? resolved.value : null
})

const opus = { model: 'claude-opus-5-6', provider: 'claude-code', effort: 'high' }
const opusRoute: ThreadModelRoute = { model: 'claude-code/claude-opus-5-6', account: null, effort: 'high' }

describe('a thread with no saved model', () => {
  live('goes on with the model it last answered on, for a person and an automation, and saves nothing', () =>
    installed({}, runs =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* prompted
        assert.deepStrictEqual(yield* routeOf(thread), newThreads, 'a thread that never answered starts on Use for new threads')
        yield* answeredOn(thread, opus)
        assert.deepStrictEqual(yield* routeOf(thread), opusRoute)
        yield* kernel.invoke(agentRun, { threadId: thread })
        yield* kernel.invoke(agentRun, { threadId: thread }).pipe(withInvocation(automation))
        assert.deepStrictEqual(yield* Ref.get(runs), [opusRoute, opusRoute])
        assert.isNull(yield* savedOn(thread), 'the thread keeps no route of its own')
        yield* answeredOn(thread, { ...opus, model: 'claude-haiku-5-5', effort: null })
        assert.deepStrictEqual(
          yield* routeOf(thread),
          { model: 'claude-code/claude-haiku-5-5', account: null, effort: null },
          'a thread that moved to another model is followed',
        )
      }),
    ),
  )

  live('goes back to the model that was chosen after an answer on a fallback, however many came in a row', () =>
    installed({}, runs =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const haiku = { ...opus, model: 'claude-haiku-5-5', effort: null }
        const sonnet = { ...opus, model: 'claude-sonnet-5-6', effort: null }
        const chosen = yield* prompted
        yield* answeredOn(chosen, opus)
        yield* fellBack(chosen, opus, haiku)
        assert.deepStrictEqual(yield* routeOf(chosen), opusRoute, 'the page names the chosen model')
        yield* fellBack(chosen, haiku, sonnet)
        assert.deepStrictEqual(yield* routeOf(chosen), opusRoute)
        yield* kernel.invoke(agentRun, { threadId: chosen })
        yield* kernel.invoke(agentRun, { threadId: chosen }).pipe(withInvocation(automation))
        assert.deepStrictEqual(yield* Ref.get(runs), [opusRoute, opusRoute], 'the next turn starts on the chosen model')
        assert.isNull(yield* savedOn(chosen))
        yield* answeredOn(chosen, sonnet)
        assert.strictEqual((yield* routeOf(chosen))?.model, 'claude-code/claude-sonnet-5-6', 'a model chosen after the fallback is followed')
        const never = yield* prompted
        yield* fellBack(never, opus, haiku)
        yield* fellBack(never, haiku, sonnet)
        assert.deepStrictEqual(yield* routeOf(never), opusRoute, 'a first answer that was a fallback names the model it stood in for')
      }),
    ),
  )

  live('changes only the effort of the model it answered on', () =>
    installed({}, () =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* prompted
        yield* answeredOn(thread, opus)
        const set = yield* kernel.invoke(modelsRouteSet, { target: { _tag: 'Thread', thread }, effort: 'low' })
        assert.deepStrictEqual(set, { ...opusRoute, effort: 'low' })
      }),
    ),
  )

  live('never goes back to a model its accounts may no longer run: a person starts on Use for new threads, an automation is refused', () =>
    installed({ cli: { refused: [opusRoute.model] }, turns: 1 }, runs =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* prompted
        yield* answeredOn(thread, opus)
        assert.deepStrictEqual(yield* routeOf(thread), newThreads)
        const refused = yield* Effect.flip(kernel.invoke(agentRun, { threadId: thread }).pipe(withInvocation(automation)))
        assert.strictEqual(refused._tag, 'TurnRouteMissing')
        yield* kernel.invoke(agentRun, { threadId: thread, wait: true })
        assert.deepStrictEqual(yield* savedOn(thread), newThreads)
        assert.deepStrictEqual(yield* Ref.get(runs), [], 'the CLI ran nothing')
      }),
    ),
  )

  live('never goes back to a CLI that is off, nor to a model its provider retired', () =>
    installed({ cli: { enabled: false } }, () =>
      Effect.gen(function* () {
        const off = yield* prompted
        yield* answeredOn(off, opus)
        assert.deepStrictEqual(yield* routeOf(off), newThreads)
        const retired = yield* prompted
        yield* answeredOn(retired, { model: 'hosted/retired', provider: 'hosted', effort: null })
        assert.deepStrictEqual(yield* routeOf(retired), newThreads)
        const listed = yield* prompted
        yield* answeredOn(listed, { model: 'hosted/current', provider: 'hosted', effort: null })
        assert.deepStrictEqual(yield* routeOf(listed), { model: 'hosted/current', account: null, effort: null })
      }),
    ),
  )

  live('that has not answered yet uses the model its run was started with', () =>
    installed({}, () =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* prompted
        yield* kernel.invoke(agentRun, { threadId: thread, model: 'failing/current', wait: true })
        yield* kernel.invoke(configUnset, { key: routeKey, scope: 'thread', thread })
        const [run] = yield* kernel.invoke(runsList, { threadId: thread, limit: 1 })
        assert.strictEqual(run?.state, 'failed', 'the thread holds no answer')
        assert.deepStrictEqual(yield* routeOf(thread), { model: 'failing/current', account: null, effort: null })
      }),
    ),
  )
})

describe('what a thread names itself still comes first', () => {
  live('its saved route, its own model and its agent', () =>
    installed({ agentLoop: { agents: [{ id: 'reviewer', model: 'scripted/reviewer' }] } }, () =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const saved = yield* prompted
        yield* answeredOn(saved, opus)
        const own = { model: 'scripted/other', account: null, effort: null }
        yield* kernel.invoke(configSet, { key: routeKey, value: own, scope: 'thread', thread: saved })
        assert.deepStrictEqual(yield* routeOf(saved), own)
        for (const [key, value, model] of [
          ['agent-loop.defaultModel', 'scripted/other', 'scripted/other'],
          ['agent-loop.agent', 'reviewer', 'scripted/reviewer'],
        ] as const) {
          const thread = yield* prompted
          yield* answeredOn(thread, opus)
          yield* kernel.invoke(configSet, { key, value, scope: 'thread', thread })
          assert.deepStrictEqual(yield* routeOf(thread), { model, account: null, effort: null }, `${key} decides, not the last answer`)
        }
      }),
    ),
  )

  live('a default agent with a model of its own', () =>
    installed({ agentLoop: { defaultAgent: 'default', agents: [{ id: 'default', model: 'scripted/own' }] }, turns: 1 }, runs =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* prompted
        yield* answeredOn(thread, opus)
        assert.deepStrictEqual(yield* routeOf(thread), { model: 'scripted/own', account: null, effort: null })
        yield* kernel.invoke(agentRun, { threadId: thread, wait: true })
        assert.deepStrictEqual(yield* Ref.get(runs), [])
        const [run] = yield* kernel.invoke(runsList, { threadId: thread, limit: 1 })
        assert.strictEqual(run?.agent?.model, 'scripted/own', 'the page names the model the turn runs on')
      }),
    ),
  )
})
