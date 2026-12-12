import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin, agentRun } from '@maocode/agent-loop'
import { Kernel } from '@maocode/kernel'
import { modelsPlugin, scriptedModels } from '@maocode/models'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { agentsMail, agentsRead, agentsSend } from '../src/index.ts'

const NoConfig = Schema.Struct({})

/**
 * A kernel of the whole built-in set (agent-mail included) plus a scripted model and the native loop, on `home`: the
 * events backend and the database are the ones `home` configures, so two kernels built this way share them and nothing
 * else.
 */
const runtimeOn = (home: string) =>
  local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins,
      builtin({
        id: 'models',
        description: 'Scripted models.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => [modelsPlugin(), scriptedModels({ turns: [() => ({ text: ['noted: the mail is in my prompt'] })], repeat: true })],
      }),
      builtin({
        id: 'agent-loop',
        description: 'Native agent loop.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => [
          agentLoopPlugin({
            defaultModel: 'scripted/default',
            agents: [{ id: 'beta', systemPrompt: 'BETA: answer every message.', tools: ['agents.send'] }],
          }),
        ],
      }),
    ],
  }).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))))

const on = <A, E>(home: string, use: Effect.Effect<A, E, Kernel>) => use.pipe(Effect.provide(runtimeOn(home)))

/**
 * plans/17 AM2: a mail's `read` state is reported across processes. Two kernels share one home — separate databases
 * connections, separate in-memory state, the `events.backend: sqlite` a real installation runs with — and the sender's
 * kernel reports the mail read after the recipient's turn ran in the other one. Nothing but the home is shared, so the
 * live follow of the sender cannot be what settles it: `agents.read` settles from the step message's `promptThrough`
 * (`plugin.ts` `settle`), which a step in another kernel wrote. Removing `settle` leaves the mail `delivered` here.
 */
describe('agent mail read state across kernels on one home', () => {
  // Two kernels boot on one home (migrations, built-ins) and a scripted turn runs in the second: above the 2 s default,
  // and slower when the machine is loaded.
  it.live(
    'a mail one kernel posted is read once another kernel ran the recipient’s turn, and the sender reports it read',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-mail-read-' })
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ events: { backend: 'sqlite', pollIntervalMs: 10 } }))
        yield* on(
          home,
          Effect.gen(function* () {
            const sender = yield* Kernel
            const sent = yield* sender.invoke(agentsSend, { to: 'agent:beta', body: 'the build is green', wake: false })
            assert.strictEqual(sent.state, 'delivered', 'only posted: no turn of the recipient has read it yet')
            assert.isNull(sent.readAt)
            const thread = sent.thread
            if (thread === null) return assert.fail('the mail was posted to the recipient’s mailbox thread')
            const recipient = yield* on(
              home,
              Effect.gen(function* () {
                const kernel = yield* Kernel
                return yield* kernel.invoke(agentRun, { threadId: thread, agent: 'beta', wait: true })
              }),
            )
            // The sender never ran that turn: what tells it the mail is read is the home the two kernels share.
            const listed = yield* sender.invoke(agentsRead, { box: 'out', limit: 10 })
            const row = listed.find(mail => mail.id === sent.id)
            if (row === undefined) return assert.fail('the sender’s outbox lists the mail it sent')
            assert.deepInclude(row, { state: 'read', runId: recipient.runId }, 'the recipient’s turn in the other kernel read it')
            const read = yield* sender.invoke(agentsMail, { id: sent.id })
            assert.strictEqual(read.state, 'read')
            assert.isNotNull(read.readAt, 'the read is durable, not a live event the sender happened to see')
            assert.isTrue((read.readAt ?? 0) >= (read.deliveredAt ?? 0), 'read follows delivered')
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    30_000,
  )
})
