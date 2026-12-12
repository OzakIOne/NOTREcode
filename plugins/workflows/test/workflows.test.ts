import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { delegationPlugin } from '@maocode/delegation'
import { CurrentInvocation, Kernel, type Plugin } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import type { ModelRequest } from '@maocode/models/contracts'
import { builtin, builtinPlugins, local, type RuntimeServices } from '@maocode/runtime'
import { threadsList } from '@maocode/threads/contracts'
import { triggersPlugin } from '@maocode/triggers'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Schema, type Scope } from 'effect'
import { workflowsPlugin, workflowsRun } from '../src/index.ts'

const NoConfig = Schema.Struct({})

/** The task the subagent was last handed: the workflow thread's own title reaches a child's prompt as lineage, so only the last user message says what this step was asked. */
const taskOf = (request: ModelRequest) => {
  const last = request.messages.filter(message => message.role === 'user').at(-1)
  if (last === undefined) return ''
  return typeof last.content === 'string' ? last.content : JSON.stringify(last.content)
}

/** Every prompt the scripted model was handed, so a test can read what a step actually asked. */
interface Transcript {
  readonly prompts: Array<string>
}

/**
 * One script for every agent: a worker answers the task it was asked, and only a prompt that already carries the
 * previous answer produces the next one — which is what proves the substitution reached the subagent.
 */
const router = (transcript: Transcript) => (request: ModelRequest) => {
  const text = taskOf(request)
  transcript.prompts.push(text)
  if (text.includes('explode')) return { fail: 'invalid-request' as const }
  if (text.includes('count apples')) return { text: ['apples: 3'] }
  if (text.includes('apples: 3') && text.includes('count pears')) return { text: ['pears: 5'] }
  return { text: ['nothing to do'] }
}

const session = <A, E>(options: { readonly home: string; readonly turns: ReadonlyArray<ScriptedStep> }, use: Effect.Effect<A, E, Kernel | Scope.Scope>) => {
  const entry = (id: string, plugins: () => ReadonlyArray<Plugin<RuntimeServices>>) =>
    builtin({ id, description: id, enabledByDefault: true, config: NoConfig, plugins })
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins.filter(each => each.id !== 'triggers' && each.id !== 'delegation' && each.id !== 'workflows'),
      entry('models', () => [modelsPlugin(), scriptedModels({ turns: options.turns })]),
      entry('agent-loop', () => [
        agentLoopPlugin({ defaultModel: 'scripted/default', agents: [{ id: 'worker', systemPrompt: 'WORKER: do the task and answer briefly.', tools: [] }] }),
      ]),
    ],
    plugins: [triggersPlugin({ reconcileInterval: '50 millis', restartDelay: '50 millis' }), delegationPlugin(), workflowsPlugin()],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))
  return use.pipe(Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

const alice = human('alice', { correlationId: 'test' })

describe('a scripted workflow', () => {
  it.live(
    'a step’s prompt receives the answer of the step it depends on',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-workflows-' })
        const transcript: Transcript = { prompts: [] }
        const turns: ReadonlyArray<ScriptedStep> = Array.from({ length: 40 }, () => router(transcript))
        yield* session(
          { home, turns },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const result = yield* kernel
              .invoke(workflowsRun, {
                steps: [
                  { id: 'a', prompt: 'Task: count apples' },
                  { id: 'b', prompt: 'Task: count pears after {{steps.a.answer}}', dependsOn: ['a'] },
                ],
              })
              .pipe(Effect.provideService(CurrentInvocation, alice))
            assert.deepStrictEqual(
              result.steps.map(step => [step.id, step.state]),
              [
                ['a', 'done'],
                ['b', 'done'],
              ],
            )
            assert.strictEqual(result.steps[0]?.answer, 'apples: 3')
            assert.strictEqual(result.steps[1]?.answer, 'pears: 5', 'the second subagent only answers 5 when its prompt carried the first answer')
            assert.isTrue(
              transcript.prompts.some(prompt => prompt.includes('count pears after apples: 3')),
              'the step’s prompt was rendered with the finished dependency’s answer',
            )
            for (const step of result.steps) assert.strictEqual(step.thread === null, false, `${step.id} ran in a thread of its own`)
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime (SQLite, every built-in) and runs two scripted subagent turns plus their reports.
    20_000,
  )

  it.live(
    'a failed step skips the steps that depend on it and leaves the others running',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-workflows-' })
        const transcript: Transcript = { prompts: [] }
        const turns: ReadonlyArray<ScriptedStep> = Array.from({ length: 40 }, () => router(transcript))
        yield* session(
          { home, turns },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const result = yield* kernel
              .invoke(workflowsRun, {
                steps: [
                  { id: 'boom', prompt: 'Task: explode', agent: 'worker' },
                  { id: 'after', prompt: 'Task: count apples after {{steps.boom.answer}}', dependsOn: ['boom'] },
                  { id: 'other', prompt: 'Task: count apples' },
                ],
              })
              .pipe(Effect.provideService(CurrentInvocation, alice))
            assert.deepStrictEqual(
              result.steps.map(step => [step.id, step.state]),
              [
                ['boom', 'failed'],
                ['after', 'skipped'],
                ['other', 'done'],
              ],
            )
            const skipped = result.steps.find(step => step.id === 'after')
            assert.include(skipped?.reason ?? '', 'boom')
            assert.strictEqual(skipped?.thread, null, 'a skipped step never started')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'a cycle is refused before any subagent starts',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-workflows-' })
        const transcript: Transcript = { prompts: [] }
        const turns: ReadonlyArray<ScriptedStep> = Array.from({ length: 10 }, () => router(transcript))
        yield* session(
          { home, turns },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const refused = yield* Effect.flip(
              kernel
                .invoke(workflowsRun, {
                  steps: [
                    { id: 'a', prompt: 'a', dependsOn: ['b'] },
                    { id: 'b', prompt: 'b', dependsOn: ['a'] },
                  ],
                })
                .pipe(Effect.provideService(CurrentInvocation, alice)),
            )
            assert.include(JSON.stringify(refused), 'a → b → a')
            assert.deepStrictEqual(yield* kernel.invoke(threadsList, {}).pipe(Effect.map(page => page.threads.length)), 0, 'nothing was created')
            assert.strictEqual(transcript.prompts.length, 0, 'no model was called')
            assert.isTrue(Option.isSome(Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String }))(refused)))
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime and answers without a model call.
    20_000,
  )
})
