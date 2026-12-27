import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, Fiber, FileSystem, Layer, Path, Queue, Schedule, Schema } from 'effect'
import { McpClient, McpProtocol } from 'effect/ai'
import { HttpClient, HttpClientRequest, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { McpGatewayServers } from '../src/index.ts'
import { KeeperClient } from '../src/keeper/client.ts'

/**
 * A session's tools across a server that is killed, with real processes: a keeper whose CLI (`/bin/sh`) prints the MCP
 * address it was given and the headers it would send there, and a server process on the same home that is killed with SIGKILL and started again on another port.
 */

const program = `${import.meta.dirname}/fixtures/mcp-server.ts`
const ownerToken = 'test-token-owner'
const decodeHeaders = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ authorization: Schema.String })))
const decodeUrl = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ url: Schema.String })))
const decodeServed = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ url: Schema.String, password: Schema.String })))

const installation = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'keeper-mcp-' })
  const served = path.join(home, 'servers', 'served.json')
  yield* fs.makeDirectory(path.dirname(served))
  yield* fs.makeDirectory(path.join(home, 'secrets'))
  yield* fs.writeFileString(path.join(home, 'secrets', 'SERVER_OWNER'), ownerToken)

  const server = Effect.gen(function* () {
    yield* fs.remove(served, { force: true })
    const child = yield* spawner.spawn(
      ChildProcess.make(host.execPath, [program], { env: { TEST_HOME: home }, extendEnv: true, stdout: 'ignore', stderr: 'inherit' }),
    )
    yield* fs.exists(served).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: ready => ready }))

    return { ...decodeServed(yield* fs.readFileString(served)), pid: child.pid, kill: Effect.ignore(child.kill({ killSignal: 'SIGKILL' })) }
  })

  /** A shell script under a keeper that was told the server's address, and the lines it prints. */
  const launch = (options: { runId: string; args: ReadonlyArray<string>; env?: Readonly<Record<string, string>>; mcp: string }) =>
    Effect.gen(function* () {
      const record = yield* KeeperClient.start(spawner, {
        home,
        runId: options.runId,
        binary: '/bin/sh',
        args: ['-c', ...options.args],
        cwd: home,
        env: { PATH: '/usr/bin:/bin', ...options.env },
        owner: { home, pid: host.pid },
        mcp: options.mcp,
        attachTimeoutMs: 60_000,
        listenTimeoutMs: 30_000,
        cleanup: [],
        account: null,
        session: null,
      })
      yield* Effect.addFinalizer(() => host.signal({ pid: record.pid, signal: 'SIGKILL' }).pipe(Effect.ignore))
      let cli: number | null = null
      const printed = yield* Queue.unbounded<string>()
      yield* KeeperClient.attach({
        record,
        authorize: Effect.void,
        launch: { input: null, end: true },
        onAttached: attached =>
          Effect.sync(() => {
            cli = attached.childPid
          }),
        onLine: line => Queue.offer(printed, line.text),
      }).pipe(Effect.scoped, Effect.ignore, Effect.forkScoped)
      yield* Effect.addFinalizer(() => (cli === null ? Effect.void : host.signalGroup({ pid: cli, signal: 'SIGKILL' }).pipe(Effect.ignore)))

      return { record, printed }
    })

  /** A session under a keeper, connected the way its CLI would: with the address the keeper put in the CLI's arguments and the headers its helper prints there. */
  const session = (runId: string) =>
    Effect.gen(function* () {
      const gateway = McpGatewayServers.reach(McpGatewayServers.for({ home, host: { execPath: '/usr/bin/false', script: undefined }, overHttp: true }), {
        served: '{"url":"http://127.0.0.1:1"}',
        project: home,
        threadId: runId,
        agent: 'claude-code',
      })
      const launched = gateway.http?.url ?? ''
      const { record, printed } = yield* launch({
        runId,
        args: ['echo "$0"; /bin/sh -c "$1"; exec sleep 600', launched, gateway.http?.headersHelper ?? ''],
        mcp: launched,
      })
      const url = yield* Queue.take(printed)
      const { authorization } = decodeHeaders(yield* Queue.take(printed))
      assert.notStrictEqual(url, launched)

      const client = yield* McpClient.make({ name: 'claude-code', version: '0' }).pipe(
        Effect.provideServiceEffect(McpClient.Transport, McpClient.http({ url, protocol: McpProtocol.v2026_07_28, headers: { authorization } })),
      )
      const tools = yield* client.listTools()

      const call = (name: string) =>
        Effect.gen(function* () {
          const tool = tools.find(each => each.name === name)
          if (tool === undefined) return yield* Effect.die(`${name} is not listed`)
          const result = yield* client.callTool({ tool })

          return { isError: result.isError === true, text: result.content.map(part => (part.type === 'text' ? part.text : '')).join('') }
        })
      return { tools, call, url, authorization, killKeeper: host.signal({ pid: record.pid, signal: 'SIGKILL' }) }
    })

  const hold = path.join(home, 'hold')
  /** How many calls ran on any server so far. */
  const ran = (ledger: 'reads' | 'writes') =>
    fs.readFileString(path.join(home, ledger)).pipe(
      Effect.map(text => text.trim().split('\n').length),
      Effect.orElseSucceed(() => 0),
    )
  return { fs, hold, launch, ran, server, session }
})

describe('a session keeps its NOTREcode tools while the server is away', () => {
  it.live(
    'calls wait for the next server, a write in flight happens once, and a session born in between has its tools',
    () =>
      Effect.gen(function* () {
        const home = yield* installation
        const first = yield* home.server
        const session = yield* home.session('run-before')
        assert.strictEqual((yield* session.call('journal.read')).text, `"read by ${first.pid}"`)

        yield* home.fs.writeFileString(home.hold, '')
        const cut = yield* Effect.forkChild(session.call('journal.write'))
        const cutRead = yield* Effect.forkChild(session.call('journal.read'))
        yield* home.ran('writes').pipe(Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: count => count === 1 }))
        yield* home.ran('reads').pipe(Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: count => count === 2 }))
        yield* first.kill
        yield* home.fs.remove(home.hold)
        const lost = yield* Fiber.join(cut)
        assert.isTrue(lost.isError)
        assert.include(lost.text, 'It was not sent again')

        const born = yield* home.session('run-between')
        assert.includeMembers(
          born.tools.map(tool => tool.name),
          ['journal.read', 'journal.write'],
        )
        const [read, written, second] = yield* Effect.all([session.call('journal.read'), born.call('journal.write'), home.server], {
          concurrency: 'unbounded',
        })
        assert.notStrictEqual(second.pid, first.pid)
        assert.strictEqual(read.text, `"read by ${second.pid}"`)
        assert.strictEqual((yield* Fiber.join(cutRead)).text, read.text, 'a read in flight is asked again')
        assert.deepStrictEqual(written, { isError: false, text: '"written"' })
        assert.strictEqual(yield* home.ran('writes'), 2, 'the cut write once, the waiting one once')
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, NodeHttpClient.layerNodeHttpOptions({ keepAlive: false })))),
    // Two servers and two keepers start as node processes from source: seconds each on a loaded machine.
    60_000,
  )

  it.live(
    'a program that takes the port a killed keeper left is sent nothing that opens a server',
    () =>
      Effect.gen(function* () {
        const home = yield* installation
        const server = yield* home.server
        const session = yield* home.session('run-killed')
        const client = yield* HttpClient.HttpClient
        const ask = (url: string) =>
          client.execute(
            HttpClientRequest.post(url).pipe(
              HttpClientRequest.setHeader('authorization', session.authorization),
              HttpClientRequest.bodyText('{}', 'application/json'),
            ),
          )

        yield* session.killKeeper
        const heard: Array<string> = []
        // The port is free once the killed process is gone.
        const listener = yield* makeNodeHttpServer({ host: '127.0.0.1', port: Number(new URL(session.url).port) }).pipe(
          Effect.retry({ schedule: Schedule.spaced('50 millis') }),
        )
        yield* listener.serve(
          Effect.map(HttpServerRequest.HttpServerRequest, request => {
            // As plain values: a `Headers` prints its secrets as `<redacted>`, and nothing could be found in that.
            heard.push(JSON.stringify(Object.entries(request.headers)))
            return HttpServerResponse.empty()
          }),
        )
        yield* ask(session.url)
        assert.lengthOf(heard, 1)
        assert.include(heard[0], session.authorization)
        for (const secret of [ownerToken, server.password]) assert.notInclude(heard[0], secret)
        assert.strictEqual((yield* ask(`${server.url}/mcp`)).status, 401, 'what it heard opens no server')
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, NodeHttpClient.layerNodeHttpOptions({ keepAlive: false })))),
    // A server and a keeper start as node processes from source.
    60_000,
  )

  it.live(
    'an address in the environment is its own too, and a CLI that is handed none has no address held for it',
    () =>
      Effect.gen(function* () {
        const home = yield* installation
        const mcp = 'http://127.0.0.1:1/mcp'
        const script = 'echo "$SETTINGS"; echo "${NOTRECODE_MCP_PASS:+a password}"; exec sleep 600'
        const [handed, without] = yield* Effect.all(
          [
            home.launch({ runId: 'run-settings', args: [script], env: { SETTINGS: `{"url":"${mcp}"}` }, mcp }),
            home.launch({ runId: 'run-without', args: [script], env: { SETTINGS: 'none' }, mcp }),
          ],
          { concurrency: 'unbounded' },
        )

        const { url } = decodeUrl(yield* Queue.take(handed.printed))
        assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/u)
        assert.notStrictEqual(url, mcp)
        assert.strictEqual(yield* Queue.take(handed.printed), 'a password')
        assert.deepStrictEqual([yield* Queue.take(without.printed), yield* Queue.take(without.printed)], ['none', ''])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two keepers start as node processes from source.
    60_000,
  )
})
