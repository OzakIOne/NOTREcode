import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { claudeCodeRuntime, codexRuntime } from '@maocode/agent-runtimes'
import { contribute, CurrentInvocation, definePlugin, Kernel, type KernelShape, type Plugin } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { modelsPlugin, scriptedModels, type ScriptedTurn } from '@maocode/models'
import type { ModelRequest } from '@maocode/models/contracts'
import { runsWatch } from '@maocode/runs'
import { builtin, builtinPlugins, local, type RuntimeServices } from '@maocode/runtime'
import { messagesList, messagesSend, type Message, threadsCreate } from '@maocode/threads/contracts'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema, type Scope, Stream } from 'effect'
import { handoffPlugin, type HandoffOptions } from '../src/index.ts'
import { RunStates } from '@maocode/runs/contracts'

const NoConfig = Schema.Struct({})

const alice = human('alice', { correlationId: 'test' })

/** Which agent a model request is for: each scripted agent's system prompt names it. */
export const agentOfRequest = (request: ModelRequest) => /You are agent ([a-z-]+)\./u.exec(request.system ?? '')?.[1] ?? 'summarizer'

export const lastUserText = (request: ModelRequest) => {
  const last = request.messages.findLast(message => message.role === 'user')
  return last?.role === 'user' ? last.content : ''
}

/** Provides a plugin's setup with services the runtime does not own (the CLI runtimes need a process spawner). */
const withServices = <R, Provided>(plugin: Plugin<R>, services: Layer.Layer<Provided>): Plugin<Exclude<R, Provided>> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

const fixtureWorkspace = (root: string) =>
  definePlugin({
    id: 'fixture-workspace',
    version: '1.0.0',
    operations: [workspaceRoot],
    setup: Effect.succeed([contribute(workspaceRoot).impl({ name: 'fixture-root', strength: 'default', run: () => Effect.succeed({ root }) })]),
  })

export interface SessionInput {
  readonly home: string
  /** Every model call goes through this script (native agents and the summarizer). */
  readonly script: (request: ModelRequest) => ScriptedTurn
  readonly handoff?: HandoffOptions
  /** The fake Claude Code and Codex CLIs (`plugins/agent-runtimes/test/fixtures/fake-cli.mjs`), run in `workspace`. */
  readonly external?: { readonly fakeCli: string; readonly workspace: string }
}

/**
 * One process lifetime on `home`: the local runtime with a scripted model, two native agents (`default`, `reviewer`),
 * optionally the external runtimes on the fake CLI, and the handoff plugin under test.
 */
export const session = <A, E>(input: SessionInput, use: Effect.Effect<A, E, Kernel | Scope.Scope>) => {
  const fake = (extra: ReadonlyArray<string>) => ({ binary: process.execPath, args: [input.external?.fakeCli ?? '', ...extra] })
  const extra = [
    builtin({
      id: 'models',
      description: 'Scripted models.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [modelsPlugin(), scriptedModels({ turns: [input.script], repeat: true, models: ['default', 'other'] })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [
        agentLoopPlugin({
          defaultModel: 'scripted/default',
          agents: [
            { id: 'default', systemPrompt: 'You are agent default.', tools: [] },
            { id: 'reviewer', systemPrompt: 'You are agent reviewer.', tools: [] },
          ],
        }),
      ],
    }),
  ]
  const external: ReadonlyArray<Plugin<RuntimeServices>> =
    input.external === undefined
      ? []
      : [
          fixtureWorkspace(input.external.workspace),
          withServices(claudeCodeRuntime(fake([])), NodeServices.layer),
          withServices(codexRuntime(fake(['--fake-codex'])), NodeServices.layer),
        ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [...builtinPlugins.filter(entry => entry.id !== 'handoff'), ...extra],
    plugins: [...external, handoffPlugin(input.handoff)],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: input.home } })))
  return use.pipe(Effect.provideService(CurrentInvocation, alice), Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

/** A fresh installation home (and workspace) under a scoped temp directory. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-handoff-' })
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })
  return {
    home: path.join(root, 'home'),
    workspace,
    fakeCli: yield* path.fromFileUrl(new URL('../../agent-runtimes/test/fixtures/fake-cli.mjs', import.meta.url)),
  }
}).pipe(Effect.provide(NodeServices.layer))

export const threadWith = (kernel: KernelShape, text: string) =>
  Effect.gen(function* () {
    const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the login bug' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
    return thread
  })

export const messagesOf = (kernel: KernelShape, thread: string): Effect.Effect<ReadonlyArray<Message>, unknown> =>
  Effect.map(kernel.invoke(messagesList, { thread, limit: 500 }), page => page.messages)

export const textsOf = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))

/** Waits on the run's own journal until it settles (no polling, no sleep). */
export const settled = (kernel: KernelShape, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(entry => entry.event._tag === 'Lifecycle' && RunStates.isTerminal(entry.event.state)),
    Stream.runHead,
  )
