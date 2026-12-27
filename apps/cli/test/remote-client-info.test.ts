import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { layerStaticTokens, makeConnectionRegistry, type SessionRecord, serve } from '@notrecode/transport'
import { ConfigProvider, Effect, Layer, Schema, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { withCaller } from '../src/caller.ts'
import { bufferedOutput } from '../src/output.ts'
import { version } from '../src/version.ts'
import { scratch, type Scratch } from '@notrecode/cli-testing/scratch'

/**
 * Chunk C: the CLI's remote calls say who they are. The server's opt-in registry (chunk A) is what records it, so each
 * case runs a real transport app — the same `serve` `notre serve` runs — with a registry on, and drives it through the
 * CLI's own remote path (`withCaller`, the caller every `--remote-url` command uses).
 */

const whoami = defineOperation({ id: 'client-info.whoami', kind: 'query', input: Schema.Struct({}), output: Schema.String })
const ticks = defineOperation({ id: 'client-info.ticks', kind: 'stream', input: Schema.Struct({}), output: Schema.Number })

const token = 'me-token'

/** A real transport app with chunk A's registry on, one token, and the two operations this file calls. */
const served = Effect.gen(function* () {
  const registry = yield* makeConnectionRegistry()
  const plugin = definePlugin({
    id: 'client-info',
    version: '1.0.0',
    operations: [whoami, ticks],
    setup: Effect.succeed([
      contribute(whoami).impl({ name: 'who', run: () => Effect.succeed('hello') }),
      contribute(ticks).impl({ name: 'one', run: () => Stream.make(1) }),
    ]),
  })
  const kernel = yield* makeKernel([plugin])
  const server = yield* serve({ expose: () => true, port: 0, connections: registry }).pipe(
    Effect.provideService(Kernel, kernel),
    Effect.provide(layerStaticTokens(new Map([[token, { participant: { id: 'me', kind: 'human' }, scope: {} }]]))),
  )

  return { registry, url: server.url }
})

/** `<home>/config.json` with the one token the CLI resolves and sends, as `notre serve` would read it. */
const configured = (dirs: Scratch) =>
  dirs.writeFile(`${dirs.home}/config.json`, JSON.stringify({ server: { tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }] } }))

/** The environment a remote command boots with: a scratch home, the token's secret, and this case's variables. */
const cliEnvironment = (options: { readonly dirs: Scratch; readonly env: Readonly<Record<string, string>> }) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnv({
      env: {
        HOME: options.dirs.home,
        NOTRECODE_HOME: options.dirs.home,
        NOTRECODE_PROJECT: options.dirs.project,
        NOTRECODE_SECRET_ME: token,
        ...options.env,
      },
    }),
  )

/** The opened sessions a registry handed its listener: a WebSocket session is forgotten when it closes. */
const opened = (registry: { subscribeOpened: (listener: (record: SessionRecord) => void) => () => void }) => {
  const records: Array<SessionRecord> = []
  registry.subscribeOpened(record => void records.push(record))
  return records
}

describe('the CLI names itself to a remote server', () => {
  it.live(
    'a remote call and a remote stream carry kind, name, version, user, machine name and platform',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* configured(dirs)
        const server = yield* served
        const buffered = yield* bufferedOutput
        const environment = Layer.mergeAll(FetchHttpClient.layer, buffered.layer, cliEnvironment({ dirs, env: { USER: 'ada', OSTYPE: 'darwin24' } }))
        const expected = { kind: 'cli', name: 'notre', version, user: 'ada', host: 'my-machine', platform: 'darwin24' } as const

        // HTTP: one `POST /invoke/<id>` per unary call.
        const called = yield* withCaller({ _tag: 'Remote', url: server.url }, { capabilities: [] }, caller => caller.invoke(whoami, {})).pipe(
          Effect.provide(environment),
        )
        assert.strictEqual(called, 'hello')
        const record = server.registry.snapshot().find(session => session.transport === 'http')
        assert.deepStrictEqual(record?.client, expected)

        // WebSocket: the transport's stream, with the same identity in its Hello.
        const sessions = opened(server.registry)
        const elements = yield* withCaller({ _tag: 'Remote', url: server.url }, { capabilities: [] }, caller =>
          Stream.runCollect(caller.stream(ticks, {})),
        ).pipe(Effect.provide(environment))
        assert.deepStrictEqual([...elements], [1])
        const socket = sessions.find(session => session.transport === 'websocket')
        assert.deepStrictEqual(socket?.client, expected)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // One runtime boot (a scratch home), one HTTP call and one WebSocket stream.
    60_000,
  )

  it.live(
    'an environment without USER, on a machine that does not say its name, still reaches the server: the fields are omitted',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* configured(dirs)
        const server = yield* served
        const nameless = Layer.succeed(Host, { ...(yield* Host), hostname: Effect.succeed(undefined) })
        const buffered = yield* bufferedOutput
        const environment = Layer.mergeAll(FetchHttpClient.layer, buffered.layer, nameless, cliEnvironment({ dirs, env: {} }))

        const called = yield* withCaller({ _tag: 'Remote', url: server.url }, { capabilities: [] }, caller => caller.invoke(whoami, {})).pipe(
          Effect.provide(environment),
        )
        assert.strictEqual(called, 'hello')
        const record = server.registry.snapshot().find(session => session.transport === 'http')
        assert.deepStrictEqual(record?.client, { kind: 'cli', name: 'notre', version })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // One runtime boot (a scratch home) and one HTTP call.
    60_000,
  )
})
