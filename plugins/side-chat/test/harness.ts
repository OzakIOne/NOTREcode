import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin, agentRun } from '@maocode/agent-loop'
import { CurrentInvocation, Kernel, type KernelShape, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { modelsPlugin, scriptedModels, type ScriptedTurn } from '@maocode/models'
import type { ModelRequest } from '@maocode/models/contracts'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { runsWatch, RunStates } from '@maocode/runs/contracts'
import { type Message, messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema, type Scope, Stream } from 'effect'
import type { SqlClient } from 'effect/sql'
import { type SideChatOptions, sideChatPlugin } from '../src/index.ts'

const NoConfig = Schema.Struct({})

const alice = human('alice', { correlationId: 'test' })

export interface SessionInput {
  readonly home: string
  /** Every model call goes through this script. */
  readonly script: (request: ModelRequest) => ScriptedTurn
  readonly options?: SideChatOptions
}

/**
 * One process lifetime on `home`: the local runtime (its built-ins, minus this plugin's own entry) with a scripted
 * model, one native agent, and the side-chat plugin under test. The installation's own SQL client is in scope too, so a
 * case can read or seed a stored link without going through the operation that would also repair it.
 */
export const session = <A, E>(input: SessionInput, use: Effect.Effect<A, E, Kernel | Scope.Scope | SqlClient.SqlClient>) => {
  const extra = [
    builtin({
      id: 'models',
      description: 'Scripted models.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [modelsPlugin(), scriptedModels({ turns: [input.script], repeat: true })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [agentLoopPlugin({ defaultModel: 'scripted/default', agents: [{ id: 'default', systemPrompt: 'You are agent default.', tools: [] }] })],
    }),
  ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [...builtinPlugins.filter(entry => entry.id !== 'side-chat'), ...extra],
    plugins: [sideChatPlugin(input.options)],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: input.home } })))
  return use.pipe(Effect.provideService(CurrentInvocation, alice), Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

/** The invocation a person's own call carries, so writing goes through as `alice`. */
const asAlice = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(withInvocation(alice))

/** A fresh installation home under a scoped temp directory. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-side-chat-' })
  return { home: path.join(root, 'home') }
}).pipe(Effect.provide(NodeServices.layer))

/** A message posted to a thread as the person, then one turn to completion. */
export const say = (kernel: KernelShape, thread: string, text: string) => asAlice(kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }))

export const prompt = (kernel: KernelShape, thread: string, text: string) =>
  Effect.gen(function* () {
    yield* say(kernel, thread, text)
    return yield* kernel.invoke(agentRun, { threadId: thread, wait: true })
  })

export const messagesOf = (kernel: KernelShape, thread: string): Effect.Effect<ReadonlyArray<Message>, unknown> =>
  Effect.map(kernel.invoke(messagesList, { thread, limit: 500 }), page => page.messages)

/** The visible text of a message: every `Text` part, joined. */
export const textOf = (message: Message) => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')

export const transcript = (messages: ReadonlyArray<Message>) => messages.map(textOf).join('\n---\n')

/** Waits on the run's own journal until it settles (no polling, no sleep). */
export const settled = (kernel: KernelShape, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(entry => entry.event._tag === 'Lifecycle' && RunStates.isTerminal(entry.event.state)),
    Stream.runHead,
  )

export const createThread = (kernel: KernelShape, title: string) => asAlice(kernel.invoke(threadsCreate, { title }))
