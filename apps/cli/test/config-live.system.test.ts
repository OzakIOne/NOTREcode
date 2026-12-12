import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { configResolve, runtimeInfo } from '@maocode/runtime'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { connect } from '@maocode/transport/client'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { recordOutput, runCliIn } from './harness.ts'

/**
 * Proof for live configuration: a running `mao serve` (its own process) applies what a separate one-shot
 * `mao config set` writes, without a restart, and says which settings wait for one.
 */
describe('mao config against a running mao serve', () => {
  it.live(
    'a set applies to the running server live: approvals, a built-in switch, a thread value; a restart-only key is reported',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const home = path.join(import.meta.dirname, '..', '.runtime', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
        yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(home, { recursive: true })))
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.writeFileString(
          path.join(home, 'config.json'),
          JSON.stringify({ server: { tokens: [{ token: 'secret:T', participant: { id: 'alice', kind: 'human' } }] } }),
        )
        const child = yield* spawner.spawn(
          ChildProcess.make('node', [path.join(import.meta.dirname, '..', 'src', 'main.ts'), 'serve', '--port', '0'], {
            env: { NOTRECODE_HOME: home, NOTRECODE_PROJECT: home, NOTRECODE_SECRET_T: 'token' },
            extendEnv: true,
            killSignal: 'SIGKILL',
          }),
        )
        const wsUrl = yield* Deferred.make<string>()
        yield* Effect.forkScoped(
          child.stdout.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.runForEach(line => (line.startsWith('ws://') ? Deferred.succeed(wsUrl, line) : Effect.void)),
          ),
        )
        const client = yield* connect(yield* Deferred.await(wsUrl), { token: 'token' })
        const transcript: Array<string> = []
        const note = (text: string) => transcript.push(`# ${text}`)
        const mao = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result = yield* runCliIn({ home, project: home, args })
            transcript.push(`$ mao ${args.join(' ')}\n${result.output.trimEnd()}`)
            assert.isTrue(result.success, result.output)
            return result
          })
        /** Waits for the server's next generation (the watcher applied the edit), then reads its info. */
        const nextGeneration = (after: number) =>
          client.generations.pipe(
            Stream.filter(info => info.id > after),
            Stream.runHead,
            Effect.timeout('10 seconds'),
            Effect.map(Option.getOrThrow),
          )
        const generationNow = Effect.map(Stream.runHead(client.generations), Option.getOrThrow)
        const show = (info: typeof runtimeInfo.output.Type) =>
          `server: approvals=${info.approvals} builtins=[${info.plugins.builtin.join(',')}] pendingRestart=[${info.pendingRestart.map(each => each.key).join(',')}]`

        const before = yield* client.invoke(runtimeInfo, {})
        note(`mao serve is running (pid ${child.pid}); every check below asks that same process over its WebSocket.`)
        transcript.push(show(before))
        assert.strictEqual(before.approvals, 'ask')
        assert.include(before.plugins.builtin, 'inbox')

        let generation = (yield* generationNow).id
        yield* mao(['config', 'set', 'approvals.mode', 'auto-edit'])
        generation = (yield* nextGeneration(generation)).id
        const approvals = yield* client.invoke(runtimeInfo, {})
        transcript.push(`${show(approvals)}  (generation ${generation}, no restart)`)
        assert.strictEqual(approvals.approvals, 'auto-edit')

        yield* mao(['config', 'set', 'inbox.enabled', 'false'])
        generation = (yield* nextGeneration(generation)).id
        const disabled = yield* client.invoke(runtimeInfo, {})
        transcript.push(`${show(disabled)}  (generation ${generation})`)
        assert.notInclude(disabled.plugins.builtin, 'inbox')

        yield* mao(['config', 'set', 'sqlite', 'elsewhere.sqlite'])
        generation = (yield* nextGeneration(generation)).id
        const pending = yield* client.invoke(runtimeInfo, {})
        transcript.push(`${show(pending)}\n  ${pending.pendingRestart.map(each => `${each.key}: ${each.reason}. ${each.hint}`).join('\n  ')}`)
        assert.deepStrictEqual(
          pending.pendingRestart.map(each => each.key),
          ['sqlite'],
        )
        assert.strictEqual(pending.sqlite, before.sqlite, 'the running database is untouched')

        const thread = yield* client.invoke(threadsCreate, { title: 'yolo' })
        const other = yield* client.invoke(threadsCreate, { title: 'careful' })
        yield* mao(['config', 'set', 'approvals.mode', 'full-access', '--thread', thread.id])
        const own = yield* client.invoke(configResolve, { key: 'approvals.mode', threadId: thread.id })
        const elsewhere = yield* client.invoke(configResolve, { key: 'approvals.mode', threadId: other.id })
        transcript.push(
          `server: config.resolve approvals.mode thread=yolo → ${own.value} (${own.source}); thread=careful → ${elsewhere.value} (${elsewhere.source})`,
        )
        assert.deepInclude(own, { value: 'full-access', source: 'thread' })
        assert.deepInclude(elsewhere, { value: 'auto-edit', source: 'installation' })
        note(`still pid ${child.pid}: nothing restarted`)

        yield* recordOutput({
          name: 'config-live',
          command: 'mao serve --port 0 (running) while another shell runs mao config set …',
          text: transcript.join('\n'),
          replace: [
            [home, '<home>'],
            [thread.id, '<yolo-thread>'],
            [String(child.pid), '<pid>'],
          ],
        })
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeSocket.layerWebSocketConstructor))),
    // One CLI server process from source (~1 s to start), four one-shot commands and three watched reloads.
    30_000,
  )

  it.live(
    'a profile file edited by hand applies to the running server like config.json',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-profile-live-' })
        yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
        const profileFile = path.join(home, 'profiles', 'live.json')
        const writeProfile = (builtins: Readonly<Record<string, { readonly enabled: boolean }>>) =>
          fs.writeFileString(
            profileFile,
            JSON.stringify({ format: 'maocode.profile', version: 1, name: 'live', config: { plugins: { builtin: builtins } } }, null, 2),
          )
        yield* writeProfile({})
        yield* fs.writeFileString(
          path.join(home, 'config.json'),
          JSON.stringify({
            profile: { default: 'live' },
            server: { tokens: [{ token: 'secret:T', participant: { id: 'alice', kind: 'human' } }] },
          }),
        )
        const child = yield* spawner.spawn(
          ChildProcess.make('node', [path.join(import.meta.dirname, '..', 'src', 'main.ts'), 'serve', '--port', '0'], {
            env: { NOTRECODE_HOME: home, NOTRECODE_PROJECT: home, NOTRECODE_SECRET_T: 'token' },
            extendEnv: true,
            killSignal: 'SIGKILL',
          }),
        )
        const wsUrl = yield* Deferred.make<string>()
        yield* Effect.forkScoped(
          child.stdout.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.runForEach(line => (line.startsWith('ws://') ? Deferred.succeed(wsUrl, line) : Effect.void)),
          ),
        )
        const client = yield* connect(yield* Deferred.await(wsUrl), { token: 'token' })
        const generationNow = Effect.map(Stream.runHead(client.generations), Option.getOrThrow)
        const transcript: Array<string> = ['# mao serve boots with ~/.maocode/profiles/live.json: no backlog.']
        const before = yield* client.invoke(runtimeInfo, {})
        const baseline = (yield* generationNow).id
        transcript.push(`server: builtins=[${before.plugins.builtin.join(',')}] (generation ${baseline})`)
        assert.notInclude(before.plugins.builtin, 'backlog')

        // The edit below is a plain file write, never a `config.set` or `profiles.*` call through maocode.
        yield* writeProfile({ backlog: { enabled: true } })
        transcript.push("$ printf '…backlog.enabled=true…' > ~/.maocode/profiles/live.json  # an editor's save")
        const applied = yield* client.generations.pipe(
          Stream.filter(info => info.id > baseline),
          Stream.runHead,
          Effect.timeout('10 seconds'),
          Effect.map(Option.getOrThrow),
        )
        const after = yield* client.invoke(runtimeInfo, {})
        transcript.push(`server: builtins now include backlog (generation ${applied.id})`)
        assert.include(after.plugins.builtin, 'backlog')

        yield* recordOutput({
          name: 'profile-live',
          command: 'mao serve --port 0 (running) while a profile file is edited by hand',
          text: transcript.join('\n'),
          replace: [
            [home, '<home>'],
            [String(child.pid), '<pid>'],
          ],
        })
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeSocket.layerWebSocketConstructor))),
    // One CLI server process from source (~1 s), one watched profile edit at a real file-system event.
    30_000,
  )

  it.live(
    'mao profile use switches the running server live, and a thread open on it keeps its messages',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-profile-live-' })
        yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
        yield* fs.writeFileString(
          path.join(home, 'profiles', 'alex.json'),
          JSON.stringify({ format: 'maocode.profile', version: 1, name: 'alex', config: { plugins: { builtin: { backlog: { enabled: true } } } } }),
        )
        yield* fs.writeFileString(
          path.join(home, 'config.json'),
          JSON.stringify({ server: { tokens: [{ token: 'secret:T', participant: { id: 'alice', kind: 'human' } }] } }),
        )
        const child = yield* spawner.spawn(
          ChildProcess.make('node', [path.join(import.meta.dirname, '..', 'src', 'main.ts'), 'serve', '--port', '0'], {
            env: { NOTRECODE_HOME: home, NOTRECODE_PROJECT: home, NOTRECODE_SECRET_T: 'token' },
            extendEnv: true,
            killSignal: 'SIGKILL',
          }),
        )
        const wsUrl = yield* Deferred.make<string>()
        yield* Effect.forkScoped(
          child.stdout.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.runForEach(line => (line.startsWith('ws://') ? Deferred.succeed(wsUrl, line) : Effect.void)),
          ),
        )
        const client = yield* connect(yield* Deferred.await(wsUrl), { token: 'token' })
        const generationNow = Effect.map(Stream.runHead(client.generations), Option.getOrThrow)
        const transcript: Array<string> = ['# mao serve boots on the defaults; a thread is opened and written to first.']
        const before = yield* client.invoke(runtimeInfo, {})
        const baseline = (yield* generationNow).id
        transcript.push(`server: builtins=[${before.plugins.builtin.join(',')}] (generation ${baseline}, pid ${child.pid})`)
        assert.notInclude(before.plugins.builtin, 'backlog', 'no profile was selected yet')

        // A thread with a message on it before the switch: it must still be there afterwards, on the same process.
        const thread = yield* client.invoke(threadsCreate, { title: 'open through the switch' })
        yield* client.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'keep me' }] })
        const written = yield* client.invoke(messagesList, { thread: thread.id })

        // The switch is another process writing profile.default, exactly as `mao profile use alex` does.
        const used = yield* runCliIn({ home, project: home, args: ['profile', 'use', 'alex'] })
        assert.isTrue(used.success, used.output)
        transcript.push(`$ mao profile use alex\n${used.stdout.trimEnd()}`)
        assert.include(used.stdout, 'profile.default = alex')

        const applied = yield* client.generations.pipe(
          Stream.filter(info => info.id > baseline),
          Stream.runHead,
          Effect.timeout('10 seconds'),
          Effect.map(Option.getOrThrow),
        )
        const after = yield* client.invoke(runtimeInfo, {})
        transcript.push(`server: builtins=[${after.plugins.builtin.join(',')}] (generation ${applied.id}, still pid ${child.pid})`)
        assert.include(after.plugins.builtin, 'backlog', 'the profile switched a built-in on in the running server')
        assert.strictEqual(after.home, before.home, 'the same installation, no restart')

        // The open thread, and the message on it, outlive the generation swap that applied the profile.
        const kept = yield* client.invoke(messagesList, { thread: thread.id })
        const textOf = (message: (typeof kept.messages)[number]) => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join(' ')
        transcript.push(`server: thread "${thread.title}" still lists ${kept.messages.length} message(s): "${kept.messages.map(textOf).join(' · ')}"`)
        assert.deepStrictEqual(
          kept.messages.map(message => message.id),
          written.messages.map(message => message.id),
          'the open thread kept its messages through the switch',
        )

        // The same installation now names alex, from either channel.
        const listed = yield* runCliIn({ home, project: home, args: ['profile', 'list'] })
        assert.isTrue(listed.success, listed.output)
        assert.include(listed.stdout, 'active: alex (installation, home)')
        transcript.push(`$ mao profile list\n${listed.stdout.split('\n').slice(0, 2).join('\n')}`)

        yield* recordOutput({
          name: 'profile-switch-live',
          command: 'mao serve --port 0 (running, a thread open) while another shell runs mao profile use alex',
          text: transcript.join('\n'),
          replace: [
            [home, '<home>'],
            [thread.id, '<thread>'],
            [String(child.pid), '<pid>'],
          ],
        })
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeSocket.layerWebSocketConstructor))),
    // One CLI server process from source (~1 s), one CLI write, one watched reload.
    30_000,
  )
})
