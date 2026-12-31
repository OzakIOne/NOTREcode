import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop/contracts'
import { type Scratch, scratch } from '@notrecode/cli-testing/scratch'
import { runsGet } from '@notrecode/runs/contracts'
import { serverBind, serverSession } from '@notrecode/runtime-contracts/shared-server'
import { startOwnedServe } from '@notrecode/serve-testing/owned-serve'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { connect } from '@notrecode/transport/client'
import { Deferred, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { bufferedOutput } from '../src/output.ts'
import { ServedAddress } from '../src/served.ts'
import { sharedServer } from '../src/shared-server/attach.ts'
import { cli, eventually, platform, readServer, stopDaemonOnClose } from './shared-server.ts'

const decodeServed = Schema.decodeUnknownSync(Schema.fromJsonString(ServedAddress))

/** A real `notre serve` over a scratch home whose settings hold `config`, and the owner's way to reach it. */
const serveWith = (options: { readonly dirs: Scratch; readonly config: object; readonly env?: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const { dirs } = options
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify(options.config))
    const server = yield* startOwnedServe({
      bundle: cli,
      home: dirs.home,
      cwd: dirs.project,
      env: { NOTRECODE_SHARED_SERVER: 'off', NOTRECODE_SHARED_SERVER_GRACE_MS: '200', ...options.env },
    })
    const token = (yield* fs.readFileString(path.join(dirs.home, 'secrets', 'SERVER_OWNER'))).trim()
    const inherited = Object.entries(globalThis.process.env).flatMap(([name, value]) =>
      name.startsWith('NOTRECODE_') && value !== undefined ? [[name, value] as const] : [],
    )

    return {
      connect: connect(server.url.replace(/^http/u, 'ws'), { token, openTimeout: '30 seconds' }),
      record: Effect.map(fs.readFileString(path.join(dirs.home, 'servers', 'served.json')), decodeServed),
      /** What a terminal on this home reports: the server's own `NOTRECODE_*` values, and what only its shell holds. */
      session: (own: Readonly<Record<string, string>>) => ({
        cwd: dirs.project,
        project: dirs.project,
        env: {
          ...Object.fromEntries(inherited),
          ...options.env,
          HOME: dirs.home,
          NOTRECODE_HOME: dirs.home,
          PATH: globalThis.process.env['PATH'] ?? '/usr/bin:/bin',
          ...own,
        },
        client: { pid: 1, build: 'test' },
      }),
    }
  })

/** Every file under `home` that holds `text`, read as bytes: a database and its log keep a value in the clear. */
const filesHolding = (home: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found = yield* Effect.forEach(
      yield* fs.readDirectory(home, { recursive: true }),
      name =>
        fs.readFile(path.join(home, name)).pipe(
          Effect.map(bytes => (new TextDecoder('latin1').decode(bytes).includes(text) ? [name] : [])),
          // A folder, a socket, or a file that went meanwhile.
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        ),
      { concurrency: 8 },
    )

    return found.flat()
  })

/**
 * Terminals on the live server (`j4t7kx2m`, plans/work/terminal-joins-live-server.md step 1). The claim is about the real
 * process: its boot, its wire and the shells its agents start.
 */
describe('terminals on a real `notre serve`', () => {
  it.live(
    'auto uses the matching serve process on first attach and reconnect without starting a daemon',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const server = yield* serveWith({ dirs, config: { cli: { terminalsJoinServer: true } } })
        yield* stopDaemonOnClose(dirs)
        const record = yield* server.record
        const buffered = yield* bufferedOutput
        const env = { ...server.session({}).env, NOTRECODE_PROJECT: dirs.project, NOTRECODE_SHARED_SERVER: 'auto' }
        const first = yield* sharedServer({ project: dirs.project, mode: 'auto', env }).pipe(Effect.provide(buffered.layer))
        assert.isUndefined(yield* readServer(dirs.home), 'auto started a second server')
        const attached = Option.getOrThrow(first)
        assert.strictEqual(attached.server.pid, record.pid)
        assert.strictEqual(attached.server.url, record.url)
        const next = yield* attached.reconnect.pipe(Effect.provide(buffered.layer))
        assert.strictEqual(Option.getOrThrow(next).server.pid, record.pid)
        assert.isUndefined(yield* readServer(dirs.home), 'reconnect started a second server')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // The scratch server boots from source and a regression can also start a daemon.
    120_000,
  )

  it.live(
    'each terminal has its own variables, closing one stops its run, and no variable is written down',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const script = path.join(dirs.root, 'turns.json')
        const shell = (match: string, command: string) => ({ match, toolCalls: [{ name: 'shell_run', params: { command } }] })
        yield* fs.writeFileString(
          script,
          JSON.stringify([
            shell('first probe', 'printf "saw:%s" "$JOIN_PROBE"'),
            { match: 'first probe', text: ['done'] },
            shell('second probe', 'printf "saw:%s" "$JOIN_PROBE"'),
            { match: 'second probe', text: ['done'] },
            // An interrupted turn lets its running tool finish first: long enough to close the terminal in, short enough to end.
            shell('wait here', 'sleep 8'),
            { match: 'wait here', text: ['done'] },
          ]),
        )
        const server = yield* serveWith({
          dirs,
          config: { approvals: { mode: 'full-access' }, cli: { terminalsJoinServer: true } },
          env: { NOTRECODE_SCRIPTED_MODEL: script },
        })
        const { terminals } = yield* server.record
        assert.strictEqual(terminals?.project, yield* fs.realPath(dirs.project))

        /** One terminal: its connection, its session, and turns on threads it bound. It lives as long as its scope. */
        const terminal = (own: Readonly<Record<string, string>>) =>
          Effect.gen(function* () {
            const client = yield* server.connect
            const attached = yield* Deferred.make<string, unknown>()
            yield* client.stream(serverSession, server.session(own)).pipe(
              Stream.runForEach(event => (event._tag === 'Attached' ? Deferred.succeed(attached, event.sessionId) : Effect.void)),
              Effect.tapCause(cause => Deferred.failCause(attached, cause)),
              Effect.forkScoped,
            )
            const sessionId = yield* Deferred.await(attached)

            return {
              client,
              start: (text: string, wait: boolean) =>
                Effect.gen(function* () {
                  const thread = yield* client.invoke(threadsCreate, { title: text })
                  yield* client.invoke(serverBind, { sessionId, thread: thread.id })
                  yield* client.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
                  const run = yield* client.invoke(agentRun, { threadId: thread.id, wait })
                  if (!wait) yield* client.invoke(serverBind, { sessionId, thread: thread.id, runId: run.runId })

                  return { thread: thread.id, runId: run.runId }
                }),
            }
          })
        const said = (each: Effect.Success<ReturnType<typeof terminal>>, thread: string) =>
          Effect.map(each.client.invoke(messagesList, { thread }), page => JSON.stringify(page.messages))

        const secret = 'join-secret-5d1c'
        const second = yield* terminal({ JOIN_PROBE: 'two' })
        const waiting = yield* Effect.scoped(
          Effect.gen(function* () {
            const first = yield* terminal({ JOIN_PROBE: 'one', JOIN_SECRET: secret })
            const [mine, theirs] = yield* Effect.all([first.start('first probe', true), second.start('second probe', true)], { concurrency: 2 })
            assert.include(yield* said(first, mine.thread), 'saw:one')
            assert.include(yield* said(second, theirs.thread), 'saw:two')
            return yield* first.start('wait here', false)
          }),
        )
        // The first terminal is gone and the second still there: it sees the run stop.
        yield* eventually(
          second.client.invoke(runsGet, { runId: waiting.runId }).pipe(
            Effect.map(run => (run.state === 'cancelled' ? true : undefined)),
            Effect.orElseSucceed(() => undefined),
          ),
          "the closed terminal's run was never stopped",
          '30 seconds',
        )
        // The reader finds what is there: the probe was printed into a thread, the secret was only ever held.
        assert.isNotEmpty(yield* filesHolding(dirs.home, 'saw:one'))
        assert.deepStrictEqual(yield* filesHolding(dirs.home, secret), [])
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // A server boots from sources and three scripted turns run.
    120_000,
  )

  it.live(
    'by default it takes no terminal and records nothing about them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const server = yield* serveWith({ dirs, config: {} })
        assert.notProperty(yield* server.record, 'terminals')
        const client = yield* server.connect
        const refused = yield* client.stream(serverSession, server.session({})).pipe(Stream.runHead, Effect.flip, Effect.option)
        assert.isTrue(Option.isSome(refused), 'a session opened on a server that takes none')
        assert.include(JSON.stringify(refused), 'server.session')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // A server boots from sources.
    90_000,
  )
})
