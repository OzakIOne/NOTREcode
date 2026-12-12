import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop/contracts'
import { defineOperation } from '@maocode/kernel'
import { pluginsHistory } from '@maocode/plugin-host'
import { runsApprove } from '@maocode/runs'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { buildCli, client, installation, platform, serve } from './support/installation.ts'

/** The contract both plugin versions implement; a client only needs the id and the schemas. */
const greet = defineOperation({
  id: 'greet.say',
  kind: 'query',
  description: 'Greets someone.',
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.String,
})

const greeterPlugin = (label: string) => `import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'

const greet = defineOperation({ id: 'greet.say', kind: 'query', description: 'Greets someone.', input: Schema.Struct({ name: Schema.String }), output: Schema.String })

export default definePlugin({
  id: 'greeter',
  version: '1.0.0',
  operations: [greet],
  setup: Effect.succeed([contribute(greet).impl({ name: 'hello', run: input => Effect.succeed('${label} hello ' + input.name) })]),
})
`

describe('criterion 4: hot-reload a native plugin during an active run without breaking it', () => {
  it.live(
    '`mao serve` reloads an edited plugin while an agent turn is parked; the turn completes on its pinned version, new calls get the new one',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const cli = yield* buildCli
        const where = yield* installation()
        yield* where.writePlugin('greeter.plugin.ts', greeterPlugin('v1'))
        yield* where.writeConfig({
          server: {
            tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }],
            expose: ['@default', 'agent.run', 'greet.say'],
          },
          plugins: { builtin: { 'agent-loop': { config: { agents: [{ id: 'default', tools: ['greet.say', 'fs.write'] }] } } } },
        })
        const script = path.join(where.root, 'turns.json')
        // greet (v1) → write a file (parks: approvals default to ask) → greet again after the reload → answer.
        yield* where.writeText(
          script,
          JSON.stringify([
            { toolCalls: [{ name: 'greet_say', params: { name: 'a' } }] },
            { toolCalls: [{ name: 'fs_write', params: { path: 'out.txt', content: 'written\n' } }] },
            { toolCalls: [{ name: 'greet_say', params: { name: 'c' } }] },
            { text: ['done'] },
          ]),
        )
        const served = yield* serve(cli, where, { NOTRECODE_SECRET_ALICE: 'alice-token', NOTRECODE_SCRIPTED_MODEL: script })
        const alice = yield* client(served.wsUrl, 'alice-token')

        const thread = yield* alice.invoke(threadsCreate, { title: 'hot reload' })
        yield* alice.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'greet a, write out.txt, greet c' }] })
        const started = yield* alice.invoke(agentRun, { threadId: thread.id, wait: true })
        assert.strictEqual(started.state, 'waitingApproval', 'the turn is active: parked on the fs.write approval')

        // Edit the plugin file under the running server; wait for the generation frame that carries the new version.
        const generations = alice.generations
        const before = yield* Stream.runHead(generations)
        const v1 = Option.getOrThrow(before).plugins.find(plugin => plugin.id === 'greeter')?.version ?? ''
        assert.match(v1, /^1\.0\.0\+/, 'a hot plugin version is stamped with its content hash')
        yield* where.writePlugin('greeter.plugin.ts', greeterPlugin('v2'))
        const reloaded = yield* generations.pipe(
          Stream.filter(info => info.plugins.some(plugin => plugin.id === 'greeter' && plugin.version !== v1)),
          Stream.runHead,
          Effect.timeout('10 seconds'),
        )
        assert.isTrue(Option.isSome(reloaded))

        // The new generation serves new calls...
        assert.strictEqual(yield* alice.invoke(greet, { name: 'b' }), 'v2 hello b')
        // ...while the parked turn resumes on the generation it pinned, through the rest of its steps.
        const approved = yield* alice.invoke(runsApprove, { runId: started.runId })
        assert.strictEqual(approved.run.state, 'completed', approved.run.reason ?? '')
        assert.strictEqual(yield* fs.readFileString(path.join(where.project, 'out.txt')), 'written\n')
        const transcript = JSON.stringify((yield* alice.invoke(messagesList, { thread: thread.id, limit: 100 })).messages)
        assert.include(transcript, 'v1 hello a')
        assert.include(transcript, 'v1 hello c', 'the step after the reload still ran the pinned v1')
        assert.notInclude(transcript, 'v2 hello c')
        assert.strictEqual(yield* alice.invoke(greet, { name: 'd' }), 'v2 hello d')

        const history = yield* alice.invoke(pluginsHistory, {})
        assert.deepStrictEqual(
          history.map(entry => entry.status),
          ['good', 'active'],
          'both versions are recorded by content hash; plugins.revert can serve v1 again',
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Bundling plus one server process, a three-step turn and a file-watch reload.
    60_000,
  )
})
