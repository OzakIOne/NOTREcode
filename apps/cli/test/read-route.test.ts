import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runMainIn } from '@notrecode/cli-testing'
import { scratch, type Scratch } from '@notrecode/cli-testing/scratch'
import { BootTrace } from '@notrecode/kernel/boot-trace'
import { HealthProof } from '@notrecode/transport/health'
import { Effect, FileSystem, Layer, Path, Ref, type Scope } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { buildKey } from '../src/shared-server/build-id.ts'

/**
 * `ops run accounts.list` booted a whole runtime (6.5 s) for a read the home's running `notre serve` answers in 0.2 s. A
 * read that declares `cli.server.orHere` now asks that server when it runs this build, and still runs here whenever the
 * server cannot answer. The server here records what reaches it, so each test proves where the read ran.
 */

const env = { NOTRECODE_SECRET_SERVER_OWNER: 'read-route-token', NOTRECODE_SECRET_GUEST: 'read-route-guest' }
/** What the recorded server proves on `/health` that it holds. */
const password = 'read-route-password'
BootTrace.enable()

/** The `plugin resolution` rows so far: one per boot of a profile. */
const resolutions = () =>
  BootTrace.report()
    .split('\n')
    .filter(line => line.trim().startsWith('plugin resolution')).length

/**
 * A server that answers `/health`, with the proof that it is this home's unless `proves` is false, and gives every invoke
 * the same answer, recording the paths invoked and the tokens they carried.
 */
const recordingServer = (answer: { readonly status: number; readonly body: unknown; readonly proves?: boolean }) =>
  Effect.gen(function* () {
    const received = yield* Ref.make<ReadonlyArray<string>>([])
    const signedInWith = yield* Ref.make<ReadonlyArray<string | undefined>>([])
    const requests = yield* Ref.make(0)
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const url = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          yield* Ref.update(requests, count => count + 1)
          yield* Ref.update(signedInWith, all => [...all, request.headers['authorization']])
          if (request.url.startsWith('/health')) {
            const proof = answer.proves === false ? {} : { proof: yield* HealthProof.answer(password, request.url) }
            return HttpServerResponse.text(JSON.stringify({ status: 'ok', ...proof }))
          }
          yield* Ref.update(received, all => [...all, request.url])

          return HttpServerResponse.text(JSON.stringify(answer.body), { status: answer.status, contentType: 'application/json' })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return {
      url,
      requests: Ref.get(requests),
      received: Ref.get(received),
      signedInWith: Effect.map(Ref.get(signedInWith), all => all.filter(value => value !== undefined)),
    }
  })

/** This home's `notre serve`, recorded at `url` by a live pid, as this build unless the test says otherwise. */
const servedHome = Effect.fn('served home')(function* (
  dirs: Scratch,
  url: string,
  options: {
    readonly build?: string
    readonly safe?: boolean
    readonly cli?: { readonly queriesViaDaemon: boolean }
    readonly token?: string
    readonly participant?: string
  } = {},
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.writeFileString(
    path.join(dirs.home, 'config.json'),
    JSON.stringify({
      server: { port: 1, tokens: [{ token: options.token ?? 'secret:SERVER_OWNER', participant: { id: options.participant ?? 'me', kind: 'human' } }] },
      participant: { id: 'me', kind: 'human' },
      ...(options.cli === undefined ? {} : { cli: options.cli }),
    }),
  )
  yield* fs.makeDirectory(path.join(dirs.home, 'servers'), { recursive: true })
  yield* fs.writeFileString(
    path.join(dirs.home, 'servers', 'served.json'),
    JSON.stringify({
      schema: 3,
      pid: process.pid,
      url,
      startedAt: 1_796_000_000_000,
      safe: options.safe === true,
      safeHint: null,
      password,
      build: options.build ?? (yield* buildKey),
    }),
  )
})

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  // Each boots the CLI up to three times in this process.
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 60_000)

const call = (dirs: Scratch, args: ReadonlyArray<string>) => runMainIn({ home: dirs.home, project: dirs.project, args: [...args], env })

/** What a server with no thread answers `threads.list`. */
const noThreads = { threads: [], next: null, since: 'route:0', empty: [] }

const threadsJson = ['threads', 'list', '--json'] as const
const threadsOp = ['ops', 'run', 'threads.list', '{}'] as const

describe('a read the running server can answer', () => {
  live('`ops run` and the generated command ask it, and start nothing here', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const server = yield* recordingServer({ status: 200, body: noThreads })
      yield* servedHome(dirs, server.url)

      const before = resolutions()
      const byId = yield* call(dirs, threadsOp)
      assert.strictEqual(byId.exitCode, 0, byId.stderr)
      assert.strictEqual(resolutions() - before, 0, '`ops run` booted no runtime in this process')

      // From source, the first generated command of a project boots once to write its command table; a bundle ships one.
      yield* call(dirs, threadsJson)
      const written = resolutions()
      const byName = yield* call(dirs, threadsJson)
      assert.strictEqual(byName.exitCode, 0, byName.stderr)
      assert.strictEqual(resolutions() - written, 0, 'and neither does the command by its name')
      for (const { stdout } of [byId, byName]) assert.include(stdout, 'route:0', 'the answer is the one the server gave')
      assert.deepStrictEqual(yield* server.received, ['/invoke/threads.list', '/invoke/threads.list', '/invoke/threads.list'])
      assert.deepStrictEqual(yield* server.signedInWith, Array(3).fill(`Bearer ${password}`), 'never the lasting owner token')
    }),
  )

  live('it runs here when the server is another build, a recovery boot, or holds no token of the owner, or the setting keeps reads here', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const server = yield* recordingServer({ status: 200, body: noThreads })
      for (const options of [
        { build: 'another-build' },
        { safe: true },
        { cli: { queriesViaDaemon: false } },
        // A token that is not the owner's, or speaks for somebody else, may see less than this process does.
        { token: 'secret:GUEST' },
        { participant: 'somebody-else' },
      ]) {
        yield* servedHome(dirs, server.url, options)
        const ran = yield* call(dirs, threadsOp)
        assert.strictEqual(ran.exitCode, 0, ran.stderr)
        assert.deepStrictEqual(yield* server.received, [], `stayed here with ${JSON.stringify(options)}`)
      }
    }),
  )

  live('it does not even call a server whose record names another build or a recovery boot', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const server = yield* recordingServer({ status: 200, body: noThreads })
      for (const options of [{ build: 'another-build' }, { safe: true }]) {
        yield* servedHome(dirs, server.url, options)
        const ran = yield* call(dirs, threadsOp)
        assert.strictEqual(ran.exitCode, 0, ran.stderr)
        assert.strictEqual(yield* server.requests, 0, `called it with ${JSON.stringify(options)}`)
      }
    }),
  )

  live('it runs here, with the same answer, when the server refuses the call', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const server = yield* recordingServer({ status: 401, body: { _tag: 'Unauthenticated' } })
      yield* servedHome(dirs, server.url)

      const byId = yield* call(dirs, threadsOp)
      assert.strictEqual(byId.exitCode, 0, byId.stderr)
      assert.deepInclude(JSON.parse(byId.stdout), { threads: [], next: null })
      const byName = yield* call(dirs, threadsJson)
      assert.strictEqual(byName.exitCode, 0, byName.stderr)
      assert.strictEqual((yield* server.received).length, 2, 'both asked the server first')
    }),
  )

  live("it runs here, and sends nothing secret, when what listens there does not prove that it is this home's server", () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const server = yield* recordingServer({ status: 200, body: noThreads, proves: false })
      yield* servedHome(dirs, server.url)

      for (const args of [threadsOp, threadsJson]) {
        const ran = yield* call(dirs, args)
        assert.strictEqual(ran.exitCode, 0, ran.stderr)
        assert.notInclude(ran.stdout, 'route:0')
      }
      assert.deepStrictEqual(yield* server.received, [])
      assert.deepStrictEqual(yield* server.signedInWith, [])
    }),
  )

  live("an agent's shell reaches it as that agent, by id and by name", () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const server = yield* recordingServer({ status: 200, body: noThreads })
      yield* servedHome(dirs, server.url)

      const shell = { ...env, NOTRE_THREAD_ID: 'thread-7', NOTRE_AGENT_ID: 'agent:tester', NOTRE_HOME: dirs.home }
      for (const args of [threadsOp, threadsJson]) {
        const ran = yield* runMainIn({ home: dirs.home, project: dirs.project, args: [...args], env: shell })
        assert.strictEqual(ran.exitCode, 0, ran.stderr)
      }
      const claims = (yield* server.received).map(address => new URL(address, server.url).searchParams.get('caller'))
      assert.deepStrictEqual(claims, Array(2).fill(JSON.stringify({ agent: 'agent:tester', thread: 'thread-7' })))
    }),
  )

  live('a read that depends on the folder never leaves this process', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const server = yield* recordingServer({ status: 200, body: noThreads })
      yield* servedHome(dirs, server.url)

      const ran = yield* call(dirs, ['ops', 'run', 'config.get', '{}'])
      assert.strictEqual(ran.exitCode, 0, ran.stderr)
      assert.deepStrictEqual(yield* server.received, [])
    }),
  )
})
