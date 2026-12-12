/**
 * Opt-in smoke for plans/17 HF1: a `summarize` handoff to the real Claude Code CLI. It spends the user's subscription,
 * so it never runs under vitest: set NOTRECODE_SMOKE_HANDOFF=1 with a signed-in `claude` on PATH, then
 * `node plugins/handoff/test/smoke.ts`. NOTRECODE_SMOKE_WORKSPACE picks the directory Claude Code runs in (default: a
 * fresh temp directory).
 *
 * The source thread carries a random token and nothing else, so the answer can only name it by having read the brief
 * the handoff wrote as the new thread's first message (Design 7: an external runtime takes the brief as its prompt).
 * The model summary stays off — the brief is deterministic — so no second account is needed.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { claudeCodeRuntime } from '@maocode/agent-runtimes'
import { contribute, definePlugin, Kernel, type KernelShape, type Plugin } from '@maocode/kernel'
import { builtin, builtinPlugins, local, type RuntimeServices } from '@maocode/runtime'
import { runsGet } from '@maocode/runs'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { Config, ConfigProvider, Console, Effect, FileSystem, Layer, Schema } from 'effect'
import { threadsHandoff } from '../src/index.ts'
import { messagesOf, settled, textsOf } from './harness.ts'

/** Provides a plugin's setup with services the runtime does not own: the CLI runtime needs a process spawner. */
const withServices = <R, Provided>(plugin: Plugin<R>, services: Layer.Layer<Provided>): Plugin<Exclude<R, Provided>> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

/** The plain directory Claude Code runs in: this smoke reads no project, so tools-core's own tools are not loaded. */
const fixtureWorkspace = (root: string) =>
  definePlugin({
    id: 'smoke-workspace',
    version: '1.0.0',
    operations: [workspaceRoot],
    setup: Effect.succeed([contribute(workspaceRoot).impl({ name: 'smoke-root', strength: 'default', run: () => Effect.succeed({ root }) })]),
  })

/** The token the brief must carry: random, so nothing this smoke wrote can contain it by accident. */
const token = `benchmark-${crypto.randomUUID().slice(0, 8)}`

/**
 * What the handed-off agent answered. The brief itself sits on the new thread as its first message — posted on the
 * caller's behalf — and it carries the token, so only the agent's own messages can prove the CLI read it.
 */
const answerOf = (kernel: KernelShape, thread: string) =>
  Effect.map(messagesOf(kernel, thread), messages => textsOf(messages.filter(message => message.author.kind === 'agent')).join('\n'))

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-smoke-handoff-' })
  const workspace = yield* Config.String('NOTRECODE_SMOKE_WORKSPACE').pipe(Config.withDefault(root))
  yield* fs.makeDirectory(workspace, { recursive: true })
  const plugins: ReadonlyArray<Plugin<RuntimeServices>> = [fixtureWorkspace(workspace), withServices(claudeCodeRuntime(), NodeServices.layer)]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins.filter(entry => entry.id !== 'agent-loop'),
      // The thread's run kind is the agent loop's: the external turn is started as `agent.run`, and the handoff's
      // `around` on that operation is what assigns the thread's new owner.
      builtin({
        id: 'agent-loop',
        description: 'The native loop, only so agent.run and agents.list exist for the external turn.',
        enabledByDefault: true,
        config: Schema.Struct({}),
        plugins: () => [agentLoopPlugin()],
      }),
    ],
    plugins,
  })
  // The whole environment, not just the home: `claude` resolves through the PATH a person's shell carries.
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env, NOTRECODE_HOME: root } })))
  yield* Effect.gen(function* () {
    const kernel = yield* Kernel
    const source = yield* kernel.invoke(threadsCreate, { title: 'carry the benchmark token' })
    yield* kernel.invoke(messagesSend, {
      thread: source.id,
      parts: [{ _tag: 'Text', text: `The benchmark token for this job is ${token}.` }],
    })
    const handoff = yield* kernel.invoke(threadsHandoff, {
      threadId: source.id,
      to: { agent: 'claude-code' },
      mode: 'summarize',
      note: 'Answer with the benchmark token from this brief, and nothing else.',
    })
    const runId = handoff.runId ?? ''
    yield* settled(kernel, runId).pipe(
      // A guard, not an assertion: a CLI that never answers would leave the smoke waiting.
      Effect.timeout('3 minutes'),
    )
    const state = (yield* kernel.invoke(runsGet, { runId })).state
    const answer = yield* answerOf(kernel, handoff.handoff.threadId)
    const namesToken = answer.includes(token)
    yield* Console.log(JSON.stringify({ thread: handoff.handoff.threadId, runId, state, token, namesToken, answer: answer.slice(-600) }, null, 2))
    if (state !== 'completed') return yield* Effect.die(new Error(`the Claude Code turn ended ${state}`))
    if (!namesToken)
      return yield* Effect.die(new Error(`Claude Code answered without naming ${token}: the summarize brief did not reach its prompt as the first message`))
  }).pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
})

Effect.gen(function* () {
  if ((yield* Config.String('NOTRECODE_SMOKE_HANDOFF').pipe(Config.withDefault(''))) !== '1')
    return yield* Console.log('Skipped: set NOTRECODE_SMOKE_HANDOFF=1 to hand a thread to the real Claude Code CLI (it spends one turn of your subscription).')
  yield* program
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
