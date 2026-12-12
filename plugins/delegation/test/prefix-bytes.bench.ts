#!/usr/bin/env node
/**
 * The spawn-cache measurement maocode can actually prove, on the native agent loop (no provider account needed):
 * how many bytes and estimated tokens a child adds to the prefix a provider caches, before and after the fix that
 * moved the lineage block out of the system prompt.
 *
 *   node plugins/delegation/test/prefix-bytes.bench.ts [--workspace <dir>]
 *
 * Prints one JSON line: the parent's and the child's cacheable prefix (tools + system), the tokens each costs, and the
 * lineage block's own size — which is exactly what a child used to add to the cached bytes, and does not add any more.
 *
 * The provider is `scripted`, so the assembly is real (instructions, tools, memory, lineage, history are the production
 * code paths) but no tokens are billed. The provider-side hit numbers for this loop are NOT measured here: a real
 * native measurement needs an API-key account, which this machine has none of (see plugins/delegation/test/README.md).
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentContext, agentLoopPlugin, agentRun } from '@maocode/agent-loop'
import { CurrentInvocation, Kernel, Kernel as KernelService } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { modelsPlugin, scriptedModels } from '@maocode/models'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { messagesSend, threadsCreate, threadsLink } from '@maocode/threads/contracts'
import { triggersPlugin } from '@maocode/triggers'
import { instructionsPlugin } from '@maocode/instructions'
import { memoryPlugin } from '@maocode/memory'
import { ConfigProvider, Console, Effect, FileSystem, Layer, Path, Schema, Stdio } from 'effect'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import type { Plugin } from '@maocode/kernel'
import { agentDelegate } from '../src/index.ts'
import { delegationPlugin } from '../src/plugin.ts'

const NoConfig = Schema.Struct({})

/** Provides a plugin's setup with services the runtime does not offer (tools-core needs a workspace and the job table). */
const withSetupServices = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> => ({
  id: plugin.id,
  version: plugin.version,
  operations: plugin.operations ?? [],
  setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
})
const alice = human('bench', { correlationId: 'spawn-cache-bench' })
/** 4 characters per token is the whole loop's own estimate (`Conversation.estimateTokens`), so the two agree. */
const tokensOf = (text: string) => Math.ceil(text.length / 4)

const turns = Array.from({ length: 60 }, () => () => ({ text: ['bench answer'] }))

const argumentsOf = Effect.flatMap(Effect.service(Stdio.Stdio), stdio => Effect.map(stdio.args, args => ({ args })))

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { args } = yield* argumentsOf
  const explicit = args.indexOf('--workspace')
  const root = explicit === -1 ? yield* fs.makeTempDirectory({ prefix: 'maocode-spawn-cache-bench-' }) : (args[explicit + 1] ?? '')
  // A realistic workspace: an AGENTS.md of the size a real repository carries, so the prefix is a real prefix.
  if (explicit === -1) {
    yield* fs.makeDirectory(root, { recursive: true })
    yield* fs.writeFileString(
      path.join(root, 'AGENTS.md'),
      Array.from({ length: 40 }, (_, index) => `Rule ${index + 1}: keep the codebase consistent and explain every change.`).join('\n'),
    )
    yield* fs.makeDirectory(path.join(root, '.jj'), { recursive: true })
  }
  const home = path.join(root, '.maocode-bench')
  // `workspace.root` points at this bench's workspace, so instruction discovery reads the AGENTS.md written above.
  const tools = withSetupServices(toolsCorePlugin(), Layer.mergeAll(NodeServices.layer, Workspace.layer(root), ShellJobs.layer))
  const extra = [
    builtin({ id: 'models', description: 'Scripted.', enabledByDefault: true, config: NoConfig, plugins: () => [modelsPlugin(), scriptedModels({ turns })] }),
    builtin({ id: 'tools', description: 'Workspace root.', enabledByDefault: true, config: NoConfig, plugins: () => [tools] }),
    builtin({
      id: 'instructions',
      description: 'AGENTS.md discovery.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [instructionsPlugin({ globalRoots: [], home })],
    }),
    builtin({ id: 'memory', description: 'Notes and the prompt digest.', enabledByDefault: true, config: NoConfig, plugins: () => [memoryPlugin()] }),
    builtin({
      id: 'agent-loop',
      description: 'Native loop.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [
        agentLoopPlugin({
          defaultModel: 'scripted/default',
          agents: [
            { id: 'coordinator', systemPrompt: 'COORDINATOR: delegate, then summarize.', tools: ['agent.delegate', 'agent.children'] },
            { id: 'worker', systemPrompt: 'WORKER: do the task and answer briefly.', tools: ['fs.read'] },
          ],
        }),
      ],
    }),
  ]
  const runtime = local({
    project: root,
    pluginLoad: 'off',
    builtins: [...builtinPlugins.filter(entry => entry.id !== 'delegation' && entry.id !== 'triggers'), ...extra],
    plugins: [triggersPlugin({ reconcileInterval: '50 millis', restartDelay: '50 millis' }), delegationPlugin()],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
  const as = <A, E>(effect: Effect.Effect<A, E, KernelService>) => effect.pipe(Effect.provideService(CurrentInvocation, alice))

  const report = yield* Effect.gen(function* () {
    const kernel = yield* Kernel
    // The note exists BEFORE the parent's turn, so both requests carry the same memory digest: a note saved between the
    // two would show up as a real divergence, not the one this bench measures.
    yield* kernel
      .invokeEncoded('memory.note', { scope: 'personal', kind: 'project', text: 'The apple count lives in apples.txt; read it before answering.' })
      .pipe(as, Effect.ignore)
    const thread = yield* kernel.invoke(threadsCreate, { title: 'parent', project: root }).pipe(as)
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Count the apples.' }] }).pipe(as)
    yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'worker', wait: true }).pipe(as)
    const delegated = yield* kernel.invoke(agentDelegate, { threadId: thread.id, tasks: [{ task: 'Task: apples', agent: 'worker', title: 'apples' }] }).pipe(as)
    const childId = delegated.children[0]?.threadId ?? ''
    yield* kernel.invoke(threadsLink, { threadId: childId, parentId: thread.id, kind: 'delegation' }).pipe(as).pipe(Effect.ignore)

    const parent = yield* kernel.invoke(agentContext, { threadId: thread.id, agent: 'worker' }).pipe(as)
    const child = yield* kernel.invoke(agentContext, { threadId: childId, agent: 'worker' }).pipe(as)
    const section = (report: typeof parent, name: string) => report.breakdown.find(part => part.section === name)?.tokens ?? 0
    const prefixBytes = (report: typeof parent) => JSON.stringify(report.tools).length + report.system.length + 1
    const lineageTokens = section(child, 'threads')
    return {
      workspace: root,
      instructions: parent.instructions,
      parent: {
        prefixBytes: prefixBytes(parent),
        prefixTokens: tokensOf(JSON.stringify(parent.tools)) + tokensOf(parent.system),
        systemBytes: parent.system.length,
      },
      child: {
        prefixBytes: prefixBytes(child),
        prefixTokens: tokensOf(JSON.stringify(child.tools)) + tokensOf(child.system),
        systemBytes: child.system.length,
        lineageTokens,
      },
      // The exact cost the pre-fix layout paid per spawn: the lineage block used to be appended to the child's system
      // prompt, so the cacheable prefix grew by those bytes and every spawn between a cold parent and a warm child paid
      // them uncached. Recomputing it here is a counterfactual of the measured assembly, not a second code path.
      beforeFix: { childPrefixTokens: tokensOf(JSON.stringify(child.tools)) + tokensOf(child.system) + lineageTokens, addedTokensPerSpawn: lineageTokens },
      saved: { tokensPerSpawn: lineageTokens, bytesPerSpawn: lineageTokens * 4, note: 'bytes is the same block, at the estimate of 4 characters per token' },
      diff: {
        systemShared: (() => {
          const limit = Math.min(parent.system.length, child.system.length)
          for (let index = 0; index < limit; index++) if (parent.system[index] !== child.system[index]) return index
          return limit
        })(),
        childSystemTail: child.system.slice(parent.system.length, parent.system.length + 400),
        parentSections: parent.system.split('\n\n---\n\n').map((part, index) => `${index}:${part.slice(0, 40)}`),
        childSections: child.system.split('\n\n---\n\n').map((part, index) => `${index}:${part.slice(0, 40)}`),
        parentMemory: parent.memory,
        childMemory: child.memory,
      },
      prefixHashEqual: parent.prefix.hash === child.prefix.hash,
      systemEqual: parent.system === child.system,
      toolsEqual: JSON.stringify(parent.tools) === JSON.stringify(child.tools),
      limit: 'scripted provider: assembly only, no provider-side cache hits are claimed',
    }
  }).pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))

  yield* Console.log(JSON.stringify(report))
  if (explicit === -1) yield* fs.remove(root, { recursive: true }).pipe(Effect.ignore)
})

Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer), Effect.scoped)).catch(error => {
  console.error(JSON.stringify({ error: String(error) }))
  process.exitCode = 1
})
