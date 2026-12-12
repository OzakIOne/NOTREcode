import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const main = new URL('../src/main.ts', import.meta.url)

/** The fields of `agents.send` / `agents.read` / `agents.mail` this test reads; the rest of the row is not asserted here. */
const MailJson = Schema.Struct({
  id: Schema.String,
  thread: Schema.NullOr(Schema.String),
  state: Schema.Literals(['queued', 'delivered', 'read', 'answered', 'refused', 'failed']),
  runId: Schema.NullOr(Schema.String),
  readAt: Schema.NullOr(Schema.Number),
})
const parse = <A, I>(schema: Schema.Codec<A, I, never, never>, text: string): A => Schema.decodeUnknownSync(schema)(JSON.parse(text))

/**
 * plans/17 AM2: `read` follows the recipient's turn (`agent.events`), and a turn in another process on the same home
 * settles it too — the posted message's `seq` is durable, and a step message carries the prompt it answered
 * (`plugins/agent-mail/README.md` §2). Three `mao` processes, one file home with `events.backend: sqlite`: the sender
 * posts the mail and exits, the recipient's scripted turn runs in a second process, and a third process reports `read`.
 */
describe('agent mail read state across mao processes', () => {
  it.live(
    'a mail sent by one process is reported read once the recipient’s turn ran in another process',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const entry = yield* path.fromFileUrl(main)
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-am2-' })
        yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ events: { backend: 'sqlite' } }))
        const script = path.join(home, 'turns.json')
        yield* fs.writeFileString(script, JSON.stringify([{ text: ['noted: the mail is in my prompt'] }]))
        const env = { NOTRECODE_HOME: home, NOTRECODE_PROJECT: home, NOTRECODE_SCRIPTED_MODEL: script }
        // A fresh process per call: that is the claim — nothing is shared but the home.
        const mao = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const child = yield* spawner.spawn(ChildProcess.make(process.execPath, [entry, ...args], { env, extendEnv: true, killSignal: 'SIGKILL' }))
            const [stdout, stderr, code] = yield* Effect.all(
              [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
              { concurrency: 'unbounded' },
            )
            if (Number(code) !== 0) return yield* Effect.fail(new Error(`mao ${args.join(' ')} exited ${Number(code)}: ${stderr}`))
            return stdout
          })

        const sent = parse(MailJson, yield* mao(['agents', 'send', 'agent:default', '--body', 'the build is green', '--wake', 'false', '--json']))
        assert.strictEqual(sent.state, 'delivered', 'the sender only posted it: no turn has read it yet')
        assert.isNull(sent.readAt)
        const thread = sent.thread
        assert.isNotNull(thread, 'the mail landed in the recipient’s mailbox thread')

        const turn = yield* mao(['chat', thread, '--agent', 'default', 'ping'])
        assert.include(turn, 'noted: the mail is in my prompt', 'the recipient’s turn ran in this process')

        const listed = parse(Schema.Array(MailJson), yield* mao(['agents', 'read', '--box', 'out', '--json']))
        assert.strictEqual(listed.find(mail => mail.id === sent.id)?.state, 'read', 'agents.read settles it from another process')

        const read = parse(MailJson, yield* mao(['agents', 'mail', sent.id, '--json']))
        assert.strictEqual(read.state, 'read')
        assert.isNotNull(read.readAt, 'the read is durable: a later process reports it')
        assert.isNotNull(read.runId, 'the recipient turn that read it is recorded')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer))),
    // Four CLI processes from source on one SQLite home (~1 s each to boot).
    60_000,
  )
})
