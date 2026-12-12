/**
 * Opt-in smoke for plans/17 GO2: does a real model read the goal round prompt? It spends one account's tokens, so it
 * never runs under vitest: set NOTRECODE_SMOKE_GOALS=1 and a real DEEPSEEK_API_KEY, then
 * `node plugins/goals/test/smoke.ts`. It needs no workspace: a goal round reads and writes nothing.
 *
 * The goal's own round budget is the cap (two rounds) and the model is the cheapest DeepSeek one. What is asserted is
 * what the README promises: the round prompt tells the agent to load the goal tools with `tools_search` when they are
 * not loaded (once per thread — loaded tools stay loaded), and the goal completes with evidence.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { Kernel } from '@maocode/kernel'
import { modelsPlugins } from '@maocode/models'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { type Message, messagesList, threadsCreate } from '@maocode/threads/contracts'
import { triggersRun } from '@maocode/triggers'
import { Config, ConfigProvider, Console, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { type Goal, goalsCreate, goalsWatch } from '../src/index.ts'

const NoConfig = Schema.Struct({})

/** The cheapest model of the account this smoke spends: one turn per round. */
const model = 'deepseek/deepseek-flash'

/** The one account the smoke spends, by reference: the key never enters this file or a log. */
const settings = { accounts: [{ id: 'smoke', provider: 'deepseek', apiKey: 'secret:DEEPSEEK_API_KEY' }] }

/** The tool calls the thread recorded, in order: its own messages, not a hook the smoke installed. */
const toolCallsOf = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'ToolCall' ? [part.tool] : [])))

const textOf = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : []))).join('\n')

/** The installation file: the one setting is the mapping that makes the plain `DEEPSEEK_API_KEY` the alias's variable. */
const installation = { secrets: { DEEPSEEK_API_KEY: 'DEEPSEEK_API_KEY' } }

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-smoke-goals-' })
  yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(installation))
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins.filter(entry => !['models', 'agent-loop'].includes(entry.id)),
      builtin({
        id: 'models',
        description: 'The real DeepSeek account DEEPSEEK_API_KEY pays for.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => modelsPlugins(settings, FetchHttpClient.layer),
      }),
      builtin({
        id: 'agent-loop',
        description: 'The native loop on one live model, with the goal tools deferred behind tools_search.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => [
          agentLoopPlugin({
            defaultModel: model,
            agents: [{ id: 'default', tools: [], deferredTools: ['goals.*'], deferred: 'always' }],
          }),
        ],
      }),
    ],
  })
  // The whole environment, not just the home: the key a person exported is what the account's reference resolves.
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env, NOTRECODE_HOME: home } })))
  yield* Effect.gen(function* () {
    const kernel = yield* Kernel
    // The trigger supervisor, as `mao serve` runs it: every goal round is a fire it consumes.
    yield* Effect.forkScoped(Stream.runDrain(kernel.stream(triggersRun, {})))
    const thread = yield* kernel.invoke(threadsCreate, { title: 'goals smoke' })
    yield* kernel.invoke(goalsCreate, {
      threadId: thread.id,
      objective: 'Report which round this is in one line. Then complete this goal with evidence naming the round you finished on.',
      maxRounds: 2,
    })
    const settled = yield* kernel.stream(goalsWatch, { threadId: thread.id }).pipe(
      Stream.map(event => event.goal),
      Stream.filter((goal): goal is Goal => goal !== null && ['complete', 'paused', 'blocked'].includes(goal.phase)),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
      // A guard, not an assertion: a live model that never settles the goal leaves the smoke waiting otherwise.
      Effect.timeout('4 minutes'),
    )
    const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 500 })
    const calls = toolCallsOf(page.messages)
    const toolsSearch = calls.filter(tool => tool === 'tools_search').length
    const goalsComplete = calls.filter(tool => tool === 'goals_complete').length
    yield* Console.log(
      JSON.stringify(
        {
          goalId: settled.id,
          phase: settled.phase,
          rounds: settled.rounds,
          reason: settled.reason,
          evidence: settled.evidence,
          toolsSearch,
          goalsComplete,
          toolCalls: calls,
          answer: textOf(page.messages).slice(-400),
        },
        null,
        2,
      ),
    )
    if (settled.phase !== 'complete')
      return yield* Effect.die(new Error(`the goal settled ${settled.phase} after ${settled.rounds} rounds (${JSON.stringify(settled.reason)})`))
    if (settled.evidence === null || settled.evidence.length < 12)
      return yield* Effect.die(new Error(`the goal completed on round ${settled.rounds} without evidence`))
    if (toolsSearch !== 1)
      return yield* Effect.die(
        new Error(`the turn made ${toolsSearch} tools_search calls, not one: the round prompt asks for one search, and loaded tools stay loaded`),
      )
    if (goalsComplete === 0) return yield* Effect.die(new Error('the goal completed, but no goals_complete call is in the thread'))
  }).pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
})

Effect.gen(function* () {
  if ((yield* Config.String('NOTRECODE_SMOKE_GOALS').pipe(Config.withDefault(''))) !== '1')
    return yield* Console.log(
      'Skipped: set NOTRECODE_SMOKE_GOALS=1 to run two real goal rounds on deepseek/deepseek-flash (it spends DEEPSEEK_API_KEY tokens).',
    )
  yield* program
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
