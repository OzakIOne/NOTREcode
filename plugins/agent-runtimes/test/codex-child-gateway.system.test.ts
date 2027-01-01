import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, it } from '@effect/vitest'
import { builtCli } from '@notrecode/cli-testing/served'
import { connect } from '@notrecode/transport/client'
import { Config, Deferred, Effect, FileSystem, Layer, Path, Schedule, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const RunView = Schema.Struct({
  state: Schema.String,
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pendingApproval: Schema.optionalKey(Schema.NullOr(Schema.Struct({ key: Schema.String }))),
})
const over = new Set(['waitingApproval', 'completed', 'failed', 'cancelled'])
const Titles = Schema.Struct({ threads: Schema.Array(Schema.Struct({ title: Schema.NullOr(Schema.String) })) })

const firstLine = Effect.fn('child first line')(function* (command: ChildProcess.Command, matches: (line: string) => boolean) {
  const child = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).spawn(command)
  const found = yield* Deferred.make<string>()
  yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(line => (matches(line) ? Deferred.succeed(found, line) : Effect.void)),
    Effect.ignore,
    Effect.forkScoped,
  )
  yield* child.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped)

  return yield* Deferred.await(found).pipe(Effect.timeout('90 seconds'))
})

const Spawn = Schema.fromJsonString(Schema.Struct({ parent: Schema.Number, child: Schema.Number }))
const Receipt = Schema.fromJsonString(
  Schema.Struct({ pid: Schema.Number, parent: Schema.Number, forms: Schema.Number, writes: Schema.Number, title: Schema.String, action: Schema.String }),
)

// The scripted app-server only relays the child's MCP form. The scratch server owns the card and the write.
it.live(
  'a Codex child asks once through the gateway and only an accepted write creates a thread',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-codex-child-' }))
      const [home, project, bin, codexHome] = ['home', 'project', 'bin', 'codex'].map(name => path.join(root, name))
      if (home === undefined || project === undefined || bin === undefined || codexHome === undefined) return yield* Effect.die('four folders')
      yield* Effect.forEach([home, path.join(project, '.codex'), path.join(project, '.git'), bin, codexHome], folder =>
        fs.makeDirectory(folder, { recursive: true }),
      )
      const fixture = yield* path.fromFileUrl(new URL('./fixtures/codex-child-gateway.mjs', import.meta.url))
      const receipt = path.join(root, 'receipt')
      yield* fs.writeFileString(
        path.join(bin, 'codex'),
        `#!/bin/sh\nexport CODEX_HOME='${codexHome}' RIG5_RECEIPT='${receipt}'\nexec '${process.execPath}' '${fixture}' "$@"\n`,
      )
      yield* fs.chmod(path.join(bin, 'codex'), 0o755)
      yield* fs.writeFileString(
        path.join(home, 'config.json'),
        JSON.stringify({ plugins: { builtin: { 'agent-runtimes': { enabled: true, config: { shellHook: false } } } } }),
      )

      const address = yield* firstLine(
        ChildProcess.make(process.execPath, [yield* builtCli, 'serve', '--no-hot', '--port', '0'], {
          cwd: project,
          env: {
            HOME: home,
            NOTRECODE_HOME: home,
            NOTRECODE_PROJECT: project,
            NOTRECODE_OPEN: '0',
            NOTRECODE_SHARED_SERVER: 'off',
            PATH: `${bin}:${yield* Config.String('PATH')}`,
          },
          extendEnv: true,
        }),
        line => line.startsWith('ws://'),
      )
      const served = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ password: Schema.String })))(
        yield* fs.readFileString(path.join(home, 'servers', 'served.json')),
      )
      const client = yield* connect(address, { token: served.password })
      const made = Effect.gen(function* () {
        const { threads } = yield* Schema.decodeUnknownEffect(Titles)(yield* client.invokeById('threads.list', {}))

        return threads.flatMap(({ title }) => (title?.startsWith('RIG5 write ') === true ? [title] : []))
      })

      for (const accept of [false, true]) {
        const { id: thread } = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(
          yield* client.invokeById('threads.create', { title: accept ? 'accept child' : 'refuse child', project }),
        )
        yield* client.invokeById('config.set', { key: 'approvals.mode', value: 'ask', scope: 'thread', thread })
        yield* client.invokeById('messages.send', { thread, parts: [{ _tag: 'Text', text: 'Start a child' }] })
        const { runId } = yield* Schema.decodeUnknownEffect(Schema.Struct({ runId: Schema.String }))(
          yield* client.invokeById('agent.run', { threadId: thread, agent: 'codex' }),
        )
        const state = Effect.flatMap(client.invokeById('runs.get', { runId }), Schema.decodeUnknownEffect(RunView))
        const settled = (answered: string | undefined) =>
          state.pipe(
            Effect.repeat({
              schedule: Schedule.spaced('100 millis'),
              until: run => over.has(run.state) && (run.state !== 'waitingApproval' || run.pendingApproval?.key !== answered),
            }),
            Effect.timeout('100 seconds'),
          )
        const pending = yield* settled(undefined)
        assert.strictEqual(pending.state, 'waitingApproval', pending.reason ?? 'the run gave no reason')
        const key = pending.pendingApproval?.key
        if (!key) return yield* Effect.die('the child write did not raise an approval card')
        const spawn = yield* Schema.decodeEffect(Spawn)(yield* fs.readFileString(receipt + '.spawn'))
        assert.notStrictEqual(spawn.parent, spawn.child)
        assert.deepStrictEqual(yield* made, [])
        yield* client.invokeById(accept ? 'runs.approve' : 'runs.reject', { runId, approval: key })
        const done = yield* settled(key)
        assert.strictEqual(done.state, 'completed', done.reason ?? 'no second approval card')
        const title = `RIG5 write child-${spawn.child}`
        const child = yield* Schema.decodeEffect(Receipt)(yield* fs.readFileString(receipt))
        assert.deepStrictEqual(child, { pid: spawn.child, parent: spawn.parent, forms: 1, writes: 1, title, action: accept ? 'accept' : 'decline' })
        assert.deepStrictEqual(yield* made, accept ? [title] : [])
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeSocket.layerWebSocketConstructor))),
  // A scratch server and two app-server turns, each with a fresh gateway.
  240_000,
)
