import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { budgetsPlugin } from '@maocode/budgets'
import { CurrentInvocation, type Invocation, Kernel, type KernelShape } from '@maocode/kernel'
import { agent, human } from '@maocode/kernel-test/invocation'
import { modelsPlugin, scriptedModels, type ScriptedTurn } from '@maocode/models'
import type { ModelRequest } from '@maocode/models/contracts'
import { runsWatch } from '@maocode/runs'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { type Fire, triggersPlugin, triggersRun } from '@maocode/triggers'
import { ConfigProvider, Effect, Layer, Option, Queue, Schema, type Scope, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Goal, goalsPlugin, type GoalsOptions, goalsWatch } from '../src/index.ts'
import { RunStates } from '@maocode/runs/contracts'

const NoConfig = Schema.Struct({})

const alice = human('alice', { correlationId: 'test' })

/** An agent calling from inside a turn of `thread`, as the agent loop calls its tools. */
export const agentIn = (thread: string): Invocation => agent('agent:default', { onBehalfOf: alice.participant, scope: { thread }, correlationId: 'agent-test' })

/** The round a request answers, read from the newest `<goal_round>` prompt; 0 outside a round. */
export const roundOf = (request: ModelRequest): number => {
  const prompt = request.messages.findLast(message => message.role === 'user' && message.content.includes('<goal_round>'))
  const match = prompt?.role === 'user' ? /Round: (\d+)\//.exec(prompt.content) : null
  return match === null ? 0 : Number(match[1])
}

/** Whether the request is the step after a tool call (the model answers the tool result). */
export const afterTool = (request: ModelRequest) => request.messages.at(-1)?.role === 'tool'

/**
 * One process lifetime on `home`: the local runtime (threads, runs, inbox, mcp…) with a scripted model whose every turn
 * is `script`, the default agent allowed the goal tools, the triggers plugin and the goals plugin under test.
 */
export const session = <A, E>(input: {
  readonly home: string
  readonly script: (request: ModelRequest) => ScriptedTurn
  readonly goals?: GoalsOptions
  /** Load the budgets plugin and price every scripted token at 1 µ$, so a goal budget can run out. */
  readonly budgets?: boolean
  /** The default agent's definition; by default it has the goal tools always loaded. */
  readonly agent?: { readonly tools: ReadonlyArray<string>; readonly deferredTools?: ReadonlyArray<string>; readonly deferred?: 'always' }
  readonly use: Effect.Effect<A, E, Kernel | Scope.Scope | SqlClient.SqlClient>
}) => {
  const extra = [
    builtin({
      id: 'models',
      description: 'Scripted models.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [
        modelsPlugin(),
        input.budgets === true
          ? scriptedModels({ turns: [input.script], repeat: true, price: { inputPerMillion: 1_000_000, outputPerMillion: 1_000_000 } })
          : scriptedModels({ turns: [input.script], repeat: true }),
      ],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [
        agentLoopPlugin({
          defaultModel: 'scripted/default',
          agents: [{ id: 'default', ...(input.agent ?? { tools: ['goals.get', 'goals.complete', 'goals.block', 'goals.extend'] }) }],
        }),
      ],
    }),
  ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [...builtinPlugins.filter(entry => !['triggers', 'delegation', 'goals'].includes(entry.id)), ...extra],
    plugins: [
      triggersPlugin({ reconcileInterval: '50 millis', restartDelay: '50 millis' }),
      goalsPlugin(input.goals),
      ...(input.budgets === true ? [budgetsPlugin({})] : []),
    ],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: input.home } })))
  return input.use.pipe(Effect.provideService(CurrentInvocation, alice), Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

/** The trigger supervisor in the background, as `mao serve` runs it; its fires are handed out one by one. */
export const supervise = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const fires = yield* Queue.unbounded<Fire>()
    yield* Effect.forkScoped(Stream.runForEach(kernel.stream(triggersRun, {}), fire => Queue.offer(fires, fire)))
    return fires
  })

/** Waits for the thread's goal to reach a state, on the goal's own change feed (no polling, no sleep). */
export const goalWhere = (kernel: KernelShape, threadId: string, predicate: (goal: Goal) => boolean) =>
  kernel.stream(goalsWatch, { threadId }).pipe(
    Stream.map(event => event.goal),
    Stream.filter((goal): goal is Goal => goal !== null && predicate(goal)),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  )

/** Waits until a run reaches a terminal state. */
export const runEnded = (kernel: KernelShape, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(event => event.event._tag === 'Lifecycle' && RunStates.isTerminal(event.event.state)),
    Stream.runHead,
  )
