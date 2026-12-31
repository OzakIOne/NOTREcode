import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker } from '../src/build-worker.ts'

const Restored = Schema.Struct({ instance: Schema.String, rendezvous: Schema.String, admitted: Schema.Boolean, stillRevoked: Schema.Boolean })
const Pairing = Schema.Struct({
  instance: Schema.String,
  rendezvous: Schema.String,
  waiting: Schema.Number,
  stable: Schema.Boolean,
  spent: Schema.Boolean,
  refusedAfterFive: Schema.Boolean,
  pendingWithoutDevice: Schema.Boolean,
  sameCode: Schema.Boolean,
  admitted: Schema.Boolean,
  wroteAsDevice: Schema.Boolean,
  outsideGrant: Schema.String,
  cutOff: Schema.Boolean,
  refusedOnReconnect: Schema.String,
  revokedRow: Schema.Boolean,
})

describe('Cloudflare profile: the object answers its room as the installation', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'pairs by code through the relay plugin, reaches only the granted thread operation, and a revoke closes the open session',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-relay-host-' })
          const entry = yield* path.fromFileUrl(new URL('./fixtures/relay-host/worker.ts', import.meta.url))
          const bundle = yield* bundleWorker({ entry, file: path.join(directory, 'worker.js'), minify: true })
          const nodeModules = [...new Set(bundle.imports.filter(id => id.startsWith('node:')))].toSorted()
          assert.deepStrictEqual(nodeModules, [], 'the relay host runs without Node compatibility')
          const config = path.join(directory, 'wrangler.json')
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              name: 'relay-host',
              main: 'worker.js',
              compatibility_date: '2026-11-01',
              no_bundle: true,
              durable_objects: {
                bindings: [
                  { name: 'RELAY', class_name: 'RelayRoom' },
                  { name: 'PAIRING', class_name: 'PairingObject' },
                ],
              },
              migrations: [{ tag: 'v1', new_sqlite_classes: ['RelayRoom', 'PairingObject'] }],
            }),
          )

          const answer = yield* Effect.acquireUseRelease(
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
            started =>
              Effect.promise(async () => {
                const ask = async (url: string) => {
                  const response = await started.fetch(`http://notrecode.local${url}`)
                  const text = await response.text()
                  assert.strictEqual(response.status, 200, `${url}: ${text}`)
                  return text
                }
                const paired = await started.fetch('http://notrecode.local/pair')
                assert.strictEqual(paired.status, 200, 'the pairing fixture must finish before reading its result')
                const pairing = Schema.decodeUnknownSync(Schema.fromJsonString(Pairing))(await paired.text())
                assert.strictEqual((await started.fetch('http://notrecode.local/pair/restart')).status, 204)
                const restored = Schema.decodeUnknownSync(Schema.fromJsonString(Restored))(await ask('/pair/restored'))
                return { pairing, restored }
              }),
            started => Effect.promise(() => started.dispose()),
          )

          assert.isTrue(answer.pairing.pendingWithoutDevice, 'the request alone creates no device')
          assert.isTrue(answer.pairing.sameCode, 'the device and installation derived the same code')
          assert.isTrue(answer.pairing.admitted, 'the issued credential belongs to the device key on the request')
          assert.isTrue(answer.pairing.wroteAsDevice, 'the thread names the device that presented its key')
          assert.strictEqual(answer.pairing.outsideGrant, 'OperationDenied')
          assert.notStrictEqual(answer.restored.instance, answer.pairing.instance)
          assert.strictEqual(answer.restored.rendezvous, answer.pairing.rendezvous)
          assert.isTrue(answer.pairing.revokedRow, 'the revoke is written to the device row')
          assert.isTrue(answer.pairing.cutOff, 'the revoked device loses its open session at once, long before the row is re-read')
          assert.strictEqual(answer.pairing.refusedOnReconnect, 'Unauthenticated')
          assert.isTrue(answer.restored.admitted)
          assert.isTrue(answer.restored.stillRevoked, 'a restart does not bring a revoked device back')
          assert.deepStrictEqual([answer.pairing.waiting, answer.pairing.stable, answer.pairing.spent, answer.pairing.refusedAfterFive], [8, true, true, true])
        }),
      // One local workerd boot, a code exchange and a second encrypted channel for the thread.
      30_000,
    )
  })
})
