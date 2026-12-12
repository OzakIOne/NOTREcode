import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { serveRelay } from '@maocode/relay/node'
import { type CliStream, runCliIn, scratch, startCli, type Scratch } from './harness.ts'
import { Duration, Effect, FileSystem, Layer, Path, Schedule, Schema, type Scope } from 'effect'

/**
 * Two real `mao serve` processes on one machine, each its own installation home, each with the opt-in LAN carrier on:
 * the serving process of one lists the LAN address it bound, and a joiner in the other home reaches it there instead of
 * through the relay. The relay is still a real loopback relay, because that is where the door and the decision travel.
 */

const environment = Layer.mergeAll(NodeServices.layer)
type TestServices = Layer.Success<typeof environment> | Scope.Scope

/** The two serves sit on the plan's fixed ports; nothing else in this suite binds them. */
const ownerPort = 7390
const viewerPort = 7391

const live = (name: string, test: () => Effect.Effect<void, unknown, TestServices>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(environment), Effect.orDie), timeout)

const settle = (dirs: Scratch, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args, env })

const configOf = Schema.Record(Schema.String, Schema.Unknown)

/**
 * Points one scratch installation at the loopback relay and turns the LAN carrier on, then writes the server token
 * `mao serve` needs so a command can reach that process (`--remote-url`).
 */
const configure = (dirs: Scratch, relay: { readonly wsUrl: string }, port: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const settings = [
      ['relay.enabled', 'true'],
      ['relay.url', relay.wsUrl],
      ['relay.appUrl', 'https://app.maocode.test/'],
      ['server.port', String(port)],
      ['server.expose', JSON.stringify(['@default', 'relay.status', 'pairing.offer', 'pairing.requests', 'pairing.decide'])],
    ] as const
    for (const [key, value] of settings) {
      const result = yield* settle(dirs, ['config', 'set', key, value])
      if (!result.success) throw new Error(`mao config set ${key} failed: ${result.output}`)
    }
    const enabled = yield* settle(dirs, ['plugins', 'enable', 'carrier-lan'])
    if (!enabled.success) throw new Error(`mao plugins enable carrier-lan failed: ${enabled.output}`)
    const file = path.join(dirs.home, 'config.json')
    const existing = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => '{}'))
    const config = Schema.decodeUnknownSync(Schema.fromJsonString(configOf))(existing)
    // Merge, never replace: `server.expose` and `server.port` were just written by `mao config set`.
    const server = typeof config.server === 'object' && config.server !== null ? config.server : {}
    yield* fs.writeFileString(
      file,
      JSON.stringify({ ...config, server: { ...server, tokens: [{ token: `secret:${secretName}`, participant: { id: 'owner', kind: 'human' } }] } }),
    )
  })

const secretName = 'LAN_SERVE'
const env = { NOTRECODE_SECRET_LAN_SERVE: 'lan-system-token' }
const remoteUrl = (port: number) => `http://127.0.0.1:${port}`

/** One encoded call on the installation's own `mao serve`: the process that holds the relay connection and the LAN listener. */
const remote = (dirs: Scratch, port: number, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const result = yield* settle(dirs, [...args, '--remote-url', remoteUrl(port)])
    if (!result.success) throw new Error(`mao ${args.join(' ')} failed: ${result.failure?.message ?? ''} ${result.failure?.hint ?? ''} ${result.stderr}`)
    const parsed: unknown = JSON.parse(result.stdout)
    return parsed
  })

/** The slice of these operation outputs the test reads, decoded rather than asserted. */
const StatusShape = Schema.Struct({ direct: Schema.Array(Schema.Struct({ kind: Schema.String, addresses: Schema.Array(Schema.String) })) })
const OfferShape = Schema.Struct({ id: Schema.String, present: Schema.Array(Schema.Struct({ kind: Schema.String, value: Schema.String })) })
const RequestsShape = Schema.Array(Schema.Struct({ id: Schema.String }))

/** Waits until the running command's status output contains `needle`; a line it never prints fails instead of hanging. */
const awaitStatus = (cli: CliStream, needle: string) =>
  cli.stderr.pipe(Effect.repeat({ until: text => text.includes(needle), schedule: Schedule.spaced('20 millis') }), Effect.timeout(Duration.seconds(30)))

describe('two mao serve processes on one LAN', () => {
  live(
    'list a direct LAN address, and a joiner in the other home pairs over it instead of the relay',
    () =>
      Effect.gen(function* () {
        const relay = yield* serveRelay({})
        const owner = yield* scratch
        const viewer = yield* scratch
        yield* configure(owner, relay, ownerPort)
        yield* configure(viewer, relay, viewerPort)

        const ownerServe = yield* startCli({ home: owner.home, project: owner.project, args: ['serve', '--port', String(ownerPort)], env })
        yield* ownerServe.nextLine.pipe(Effect.timeout(Duration.seconds(30)))
        const viewerServe = yield* startCli({ home: viewer.home, project: viewer.project, args: ['serve', '--port', String(viewerPort)], env })
        yield* viewerServe.nextLine.pipe(Effect.timeout(Duration.seconds(30)))

        // Both real servers bound a LAN address beside the relay, and each says which one it answers on.
        const ownerStatus = Schema.decodeUnknownSync(StatusShape)(yield* remote(owner, ownerPort, ['ops', 'run', 'relay.status', '{}']))
        const direct = ownerStatus.direct
        assert.deepStrictEqual(
          direct.map(reach => reach.kind),
          ['lan'],
          'the serving installation listens on the LAN beside the relay',
        )
        const viewerStatus = Schema.decodeUnknownSync(StatusShape)(yield* remote(viewer, viewerPort, ['ops', 'run', 'relay.status', '{}']))
        assert.deepStrictEqual(
          viewerStatus.direct.map(reach => reach.kind),
          ['lan'],
          'the other installation listens on the LAN too',
        )

        // A door minted in the serving process carries that address to whoever joins.
        const offer = Schema.decodeUnknownSync(OfferShape)(
          yield* remote(owner, ownerPort, [
            'ops',
            'run',
            'pairing.offer',
            JSON.stringify({ method: 'code', grant: { expose: ['@default'] }, ttlSeconds: 600 }),
          ]),
        )
        const present = offer.present
        const code = present.find(each => each.kind === 'code')?.value ?? ''
        assert.match(code, /^mao-door-1:/u, 'the serving process minted a door code')

        const joining = yield* startCli({ home: viewer.home, project: viewer.project, args: ['join', code, '--name', 'viewer'], env })
        yield* awaitStatus(joining, 'match code')
        // The owner still decides: the joiner waits at its door until this call admits it.
        const request = yield* Effect.repeat(
          Effect.map(remote(owner, ownerPort, ['ops', 'run', 'pairing.requests', JSON.stringify({ method: 'code', offer: offer.id })]), decoded =>
            Schema.decodeUnknownSync(RequestsShape)(decoded),
          ),
          { until: rows => rows.length > 0, schedule: Schedule.spaced(Duration.millis(50)) },
        )
        const first = request[0]
        if (first === undefined) return assert.fail('the owner has no pairing request to decide')
        yield* remote(owner, ownerPort, ['ops', 'run', 'pairing.decide', JSON.stringify({ method: 'code', request: first.id, allow: true, confirm: true })])

        const joined = yield* joining.nextLine.pipe(Effect.timeout(Duration.seconds(30)))
        assert.include(joined, 'via lan', 'the joiner reached the other installation on its LAN address, not through the relay')
        yield* joining.stop
        yield* ownerServe.stop
        yield* viewerServe.stop
      }),
    // Two `mao serve` processes booting a whole runtime each, a door, a decision and a LAN handshake.
    180_000,
  )
})
