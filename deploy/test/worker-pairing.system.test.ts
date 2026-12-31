import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { pairingOffer, pairingRequests } from '@notrecode/pairing/contracts'
import { PairingDoors, relayCryptoLayer } from '@notrecode/relay'
import { pairByCode } from '@notrecode/relay/client'
import { devicesList } from '@notrecode/relay/contracts'
import { Thread } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, Schedule, Schema } from 'effect'
import { Socket } from 'effect/socket'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker } from '../src/build-worker.ts'

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

const owner = 'local-owner-token'

const call = (worker: DevWorker, id: string, body: Schema.Json, bearer: string) =>
  Effect.promise(async () => {
    const response = await worker.fetch(`http://notrecode.local/invoke/${id}`, {
      method: 'POST',
      headers: new Headers({ 'content-type': 'application/json', authorization: `Bearer ${bearer}` }),
      body: JSON.stringify(body),
    })
    return { status: response.status, text: await response.text() }
  })

/** One operation as the owner; a refusal fails the test with the Worker's own words. */
const invoke = <S extends Schema.Top>(worker: DevWorker, id: string, body: Schema.Json, output: S) =>
  Effect.flatMap(call(worker, id, body, owner), ({ status, text }) => {
    assert.strictEqual(status, 200, `${id}: ${text}`)
    return Schema.decodeUnknownEffect(Schema.fromJsonString(output))(text)
  })

/** The deployment's own entry, bundled as it deploys, with pairing turned on and the room bound. */
const boot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-worker-pairing-' })
  const entry = yield* path.fromFileUrl(new URL('../src/worker.ts', import.meta.url))
  const bundle = yield* bundleWorker({ entry, file: path.join(directory, 'worker.js'), minify: true })
  assert.deepStrictEqual([...new Set(bundle.imports.filter(id => id.startsWith('node:')))], [], 'the paired Worker runs without Node compatibility')
  const config = path.join(directory, 'wrangler.json')
  yield* fs.writeFileString(
    config,
    JSON.stringify({
      name: 'worker-pairing',
      main: 'worker.js',
      compatibility_date: '2026-11-01',
      no_bundle: true,
      durable_objects: {
        bindings: [
          { name: 'THREADS', class_name: 'ThreadsObject' },
          { name: 'RELAY', class_name: 'RelayRoom' },
        ],
      },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['ThreadsObject', 'RelayRoom'] }],
      // The relay address an offer names; the test dials the local Worker in its place.
      vars: { NOTRECODE_TOKEN: owner, NOTRECODE_PAIRING: 'on', NOTRECODE_RELAY_URL: 'wss://relay.internal' },
    }),
  )
  const worker = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const started = await unstable_startWorker({
        config,
        dev: {
          server: { port: 0 },
          inspector: false,
          persist: path.join(directory, 'state'),
          logLevel: 'warn',
          watch: false,
          enableContainers: false,
          generateTypes: false,
        },
      })
      await started.ready
      return started
    }),
    started => Effect.promise(() => started.dispose()),
  )
  const relay = (yield* Effect.promise(() => worker.url)).origin.replace(/^http/, 'ws')

  return { worker, relay }
})

const joining = Layer.mergeAll(relayCryptoLayer, Socket.layerWebSocketConstructorGlobal)

describe('Cloudflare profile: pairing in the deployed Worker', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'the owner offers a code, decides after comparing it, and the device then writes as itself until revoked',
      () =>
        Effect.gen(function* () {
          const { worker, relay } = yield* boot
          const tooLong = yield* call(worker, pairingOffer.id, { method: 'code', grant: { expose: [] }, ttlSeconds: 7_200 }, owner)
          assert.notStrictEqual(tooLong.status, 200, 'an offer over an hour is refused')
          const stranger = yield* Effect.promise(() =>
            worker.fetch('http://worker.local/health', { headers: new Headers({ 'x-notrecode-installation': 'made-up' }) }),
          )
          assert.strictEqual(stranger.status, 404, 'an installation the deployment does not serve is never created')
          const offer = yield* invoke(worker, pairingOffer.id, { method: 'code', grant: { expose: ['threads.create'] } }, pairingOffer.output)
          const code = offer.present.find(each => each.kind === 'code')?.value ?? ''
          const door = Option.getOrThrow(PairingDoors.parse(code))
          assert.strictEqual(door.relay, 'wss://relay.internal', 'the offer names the configured relay address')

          // The joiner is a second machine: it reaches the room only if the object opened its host socket for the offer.
          const shown = yield* Deferred.make<string>()
          const phone = yield* Effect.forkChild(
            pairByCode({ door: { ...door, relay }, name: 'phone', onCode: sas => Deferred.succeed(shown, sas).pipe(Effect.asVoid) }).pipe(
              Effect.provide(joining),
            ),
          )
          const sas = yield* Deferred.await(shown)
          const [request] = yield* invoke(worker, pairingRequests.id, { method: 'code', offer: offer.id }, pairingRequests.output).pipe(
            Effect.repeat({ until: requests => requests.length > 0, schedule: Schedule.spaced('50 millis') }),
          )
          assert.isDefined(request)
          assert.strictEqual(request?.code, sas, 'the owner reads the code the joiner shows')
          const decided = yield* call(worker, 'pairing.decide', { method: 'code', request: request?.id ?? '', allow: true, confirm: true }, owner)
          assert.strictEqual(decided.status, 200, decided.text)
          const credentials = yield* Fiber.join(phone)

          // The device's own credential, over plain HTTP: its grant, as itself, and nothing an owner does.
          const created = yield* call(worker, 'threads.create', { title: 'From the paired phone' }, credentials.token)
          assert.strictEqual(created.status, 200, created.text)
          const thread = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Thread))(created.text)
          assert.strictEqual(thread.createdBy.id, request?.did, 'the write is recorded as the device')
          const outsideGrant = yield* call(worker, 'threads.list', {}, credentials.token)
          assert.notStrictEqual(outsideGrant.status, 200, 'an operation outside the grant is refused')
          const offerAsDevice = yield* call(worker, pairingOffer.id, { method: 'code', grant: { expose: [] } }, credentials.token)
          assert.notStrictEqual(offerAsDevice.status, 200, 'a device mints no offer')

          const listed = yield* invoke(worker, devicesList.id, {}, devicesList.output)
          const device = listed.devices.find(each => each.did === request?.did)
          assert.isDefined(device, 'the owner sees the paired device')
          const revoked = yield* call(worker, 'devices.revoke', { id: device?.id ?? '', confirm: true }, owner)
          assert.strictEqual(revoked.status, 200, revoked.text)
          const afterRevoke = yield* call(worker, 'threads.create', { title: 'After the revoke' }, credentials.token)
          assert.strictEqual(afterRevoke.status, 401, 'a revoked device is refused on its next call')
        }).pipe(Effect.scoped),
      60_000, // bundles the Worker and starts workerd once
    )
  })
})
