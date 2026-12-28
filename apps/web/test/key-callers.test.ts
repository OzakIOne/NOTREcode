import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { testInstallation } from '@notrecode/relay/testing'
import { OperationDenied } from '@notrecode/kernel/errors'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { relayPlugin } from '@notrecode/relay'
import { relayCryptoLayer } from '@notrecode/relay/channel'
import { type DeviceCredentials, pairDevice, PairingLinks, RelaySocket } from '@notrecode/relay/client'
import { devicesList, devicesPair, devicesTrust, relayServe } from '@notrecode/relay/contracts'
import { serveRelay } from '@notrecode/relay/node'
import { exposureOf } from '@notrecode/runtime-contracts/exposure-groups'
import { layerEnvSecrets } from '@notrecode/runtime-contracts/secrets'
import { makeSecretSharingPlugin } from '@notrecode/secret-sharing'
import { secretsAudit, secretsKeys, secretsRequest, secretsRun, secretsStop, sharingOperations } from '@notrecode/secret-sharing/contracts'
import { connect } from '@notrecode/transport/client'
import { ConfigProvider, Deferred, Effect, Layer, Option, Stream } from 'effect'
import { Socket } from 'effect/socket'

/**
 * Who may use the keys of a machine: its owner and the agents that run on it. The devices here are really paired, over a
 * relay on this machine. No key holder runs, so a caller who gets past the guard is told that the machine has none.
 * `secrets.run` has the same callers; the address it names is a second installation, whose audit shows who asked it.
 */

const keyOperations = [secretsRequest.id, secretsKeys.id, secretsStop.id]
const request = { key: 'TOKEN', method: 'GET', url: 'https://api.example.test/v1/me' } as const
const owner = human('local', { correlationId: 'key-callers' })
const as = (participant: Participant) => withInvocation({ ...owner, participant })
const local: Participant = { id: 'local', kind: 'human' }

const environment = Layer.mergeAll(
  NodeServices.layer,
  Socket.layerWebSocketConstructorGlobal,
  relayCryptoLayer,
  layerEnvSecrets().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
)

/** An installation of somebody else's, with the plugin on. */
const elsewhere = Effect.gen(function* () {
  const sharing = makeSecretSharingPlugin()
  const services = yield* Effect.context<Layer.Success<typeof environment>>()

  return yield* testInstallation({
    plugins: [
      definePlugin({ id: sharing.id, version: sharing.version, operations: sharing.operations ?? [], setup: Effect.provideContext(sharing.setup, services) }),
    ],
  })
})

const installation = Effect.gen(function* () {
  const relay = yield* serveRelay({})
  const sharing = makeSecretSharingPlugin()
  const devices = relayPlugin({
    url: relay.wsUrl,
    appUrl: 'https://app.notrecode.test/',
    expandExposure: ({ expose }) => exposureOf({ expose, operations: sharingOperations }),
  })
  const services = yield* Effect.context<Layer.Success<typeof environment>>()
  const { kernel } = yield* testInstallation({
    plugins: [
      definePlugin({ id: sharing.id, version: sharing.version, operations: sharing.operations ?? [], setup: Effect.provideContext(sharing.setup, services) }),
      definePlugin({ id: devices.id, version: devices.version, operations: devices.operations ?? [], setup: Effect.provideContext(devices.setup, services) }),
    ],
  })
  const connected = yield* Deferred.make<void>()
  yield* kernel.stream(relayServe, {}).pipe(
    Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
    Effect.forkScoped,
  )
  yield* Deferred.await(connected)

  /** A device paired as an administrator that was also granted the three operations by name. */
  const pair = Effect.gen(function* () {
    const pairing = yield* kernel.invoke(devicesPair, { expose: ['@default', '@ui', '@admin', ...keyOperations] })
    const link = Option.getOrThrow(PairingLinks.parse(pairing.link))

    return yield* pairDevice({ link, name: 'phone' })
  })

  return { kernel, pair }
})

const clientOf = (credentials: DeviceCredentials) =>
  connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials)))

const refused = (error: unknown) => {
  assert.instanceOf(error, OperationDenied)
  if (!(error instanceof OperationDenied)) return
  assert.include(error.by, 'this-machine')
  assert.include(error.reason, 'only by its owner and the agents that run on it, not from a paired device')
}

const passed = (error: { readonly _tag: string; readonly reason?: unknown }) =>
  assert.deepStrictEqual([error._tag, error.reason], ['KeyRequestRefused', 'holder-missing'])

describe('who may use the keys of this machine', () => {
  it.live('answers the owner and the agents that run here', () =>
    Effect.gen(function* () {
      const { kernel } = yield* installation
      const callers: ReadonlyArray<Participant> = [
        local,
        { id: 'claude', kind: 'agent' },
        { id: 'claude', kind: 'agent', onBehalfOf: local },
        { id: 'helper', kind: 'agent', onBehalfOf: { id: 'claude', kind: 'agent', onBehalfOf: local } },
      ]
      for (const caller of callers) {
        passed(yield* Effect.flip(kernel.invoke(secretsRequest, request).pipe(as(caller))))
        passed(yield* Effect.flip(kernel.invoke(secretsKeys, {}).pipe(as(caller))))
        passed(yield* Effect.flip(kernel.invoke(secretsStop, {}).pipe(as(caller))))
      }
    }).pipe(Effect.scoped, Effect.provide(environment)),
  )

  it.live(
    'refuses a paired administrator device, also once the owner names it theirs, and an agent working for it',
    () =>
      Effect.gen(function* () {
        const { kernel, pair } = yield* installation
        const credentials = yield* pair
        const refusesAll = Effect.gen(function* () {
          const device = yield* clientOf(credentials)
          refused(yield* Effect.flip(device.invoke(secretsRequest, request)))
          refused(yield* Effect.flip(device.invoke(secretsKeys, {})))
          refused(yield* Effect.flip(device.invoke(secretsStop, {})))
        })
        yield* refusesAll

        const listed = (yield* kernel.invoke(devicesList, {})).devices[0]
        assert.isDefined(listed)
        yield* kernel.invoke(devicesTrust, { id: listed.id, owner: true, confirm: true }).pipe(withInvocation(owner))
        yield* refusesAll

        const device: Participant = { id: listed.did, kind: 'human' }
        refused(yield* Effect.flip(kernel.invoke(secretsRequest, request).pipe(as({ id: 'claude', kind: 'agent', onBehalfOf: device }))))
      }).pipe(Effect.scoped, Effect.provide(environment)),
    15_000,
  )

  it.live(
    'refuses a paired administrator device a run with shared secrets, before the address it names is asked',
    () =>
      Effect.gen(function* () {
        const { kernel, pair } = yield* installation
        const other = yield* elsewhere
        const run = { owner: other.url, scope: 'bridge', secrets: [{ secret: 'INVENTED' }], command: ['node', '-e', '0'], waitMs: 0 } as const
        const asked = Effect.map(other.kernel.invoke(secretsAudit, {}).pipe(withInvocation(owner)), audit => audit.entries.length)
        const credentials = yield* pair
        const refusesRun = Effect.gen(function* () {
          const device = yield* clientOf(credentials)
          refused(yield* Effect.flip(device.invoke(secretsRun, run)))
          assert.strictEqual(yield* asked, 0)
        })
        yield* refusesRun

        const listed = (yield* kernel.invoke(devicesList, {})).devices[0]
        assert.isDefined(listed)
        yield* kernel.invoke(devicesTrust, { id: listed.id, owner: true, confirm: true }).pipe(withInvocation(owner))
        yield* refusesRun

        // The owner here gets as far as the other installation, which has no grant for this machine.
        for (const caller of [local, { id: 'claude', kind: 'agent', onBehalfOf: local } as const]) {
          const answer = yield* Effect.flip(kernel.invoke(secretsRun, run).pipe(as(caller)))
          assert.strictEqual(answer._tag, 'SharingFailure')
        }
        assert.strictEqual(yield* asked, 2)
      }).pipe(Effect.scoped, Effect.provide(environment)),
    15_000,
  )

  it.live('refuses another installation', () =>
    Effect.gen(function* () {
      const { kernel } = yield* installation
      refused(yield* Effect.flip(kernel.invoke(secretsRequest, request).pipe(as({ ...local, installation: 'did:key:elsewhere' }))))
    }).pipe(Effect.scoped, Effect.provide(environment)),
  )
})
