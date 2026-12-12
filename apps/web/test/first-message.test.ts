import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop/contracts'
import { Kernel } from '@maocode/kernel'
import { local } from '@maocode/runtime'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect'
import { webBuiltins } from '../src/server/profile.ts'

/**
 * The dev app's own composition (the web profile) on an installation with no model account: the offline demo is a test
 * model and never loads here, so the first message a web thread sends refuses with the hint that names `mao setup`.
 */
describe('the web profile on a fresh install', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'refuses its first message with the add-a-model hint, never answering on the offline demo',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const home = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-web-' }), 'home')
            yield* fs.makeDirectory(home, { recursive: true })
            yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({}))
            const runtime = local({
              project: null,
              pluginLoad: 'off',
              builtins: webBuiltins({ scriptedTurns: undefined, project: null, coreTools: false }),
            })
            const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
            yield* Effect.gen(function* () {
              const kernel = yield* Kernel
              const thread = yield* kernel.invoke(threadsCreate, { title: 'first' })
              yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'hi' }] })
              const refused = yield* Effect.flip(kernel.invoke(agentRun, { threadId: thread.id, wait: true }))
              assert.strictEqual(refused._tag, 'AgentModelMissing')
              assert.include('hint' in refused ? refused.hint : '', 'Run `mao setup` to connect a model')
              const messages = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 50 })
              assert.isFalse(
                messages.messages.some(message => message.author.kind === 'agent'),
                'nothing answered',
              )
            }).pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
          }),
        ),
      30_000,
    )
  })
})
