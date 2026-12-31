import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, FileSystem, Layer, Path, Ref } from 'effect'
import * as SecureRandom from 'effect/crypto/SecureRandom'
import * as Signature from 'effect/crypto/Signature'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { pluginsAsset, pluginsCatalog } from '../src/contracts.ts'
import { PluginIndex } from '../src/plugin-index.ts'
import { scratch, session } from './harness.ts'

// Each test boots a runtime: seconds, not milliseconds.
const boots = 30_000

/** The smallest PNG there is: a screenshot the index links by URL. */
const png = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d,
  0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

/** A static host for `notrecode.catalog.json` and one screenshot; `up` false answers 503, like a host that is down. */
const indexHost = Effect.gen(function* () {
  const up = yield* Ref.make(true)
  const body = yield* Ref.make('')
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      if (!(yield* Ref.get(up))) return HttpServerResponse.text('down', { status: 503 })

      if (request.url === '/shot.png') return HttpServerResponse.uint8Array(png, { contentType: 'image/png' })
      return HttpServerResponse.text(yield* Ref.get(body), { contentType: 'application/json' })
    }),
  )

  return { url: HttpServer.formatAddress(server.address), up, body }
})

const identities = KeyIdentities.layer.pipe(Layer.provide(Signature.layerWebCrypto), Layer.provide(SecureRandom.layerWebCrypto))

/**
 * The public catalog (plans/work/marketplace-plan.md D7, D12): `plugins.catalog` lists what `notrecode.catalog.json` names next to the
 * installation's plugins, with the source to install from and a signature verdict that is shown, never enforced; a
 * host that stops answering leaves the last copy standing, and a screenshot the index links is served by
 * `plugins.asset`, so the browser never loads a remote URL.
 */
describe('plugins.catalog with the public catalog', () => {
  it.live(
    'joins index releases with their signature verdict, survives the host going down, and serves a linked screenshot',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const host = yield* indexHost
        const keys = yield* KeyIdentities
        const publisher = yield* keys.generate
        const signed = { id: 'linear-sync', version: '1.2.0', source: 'npm:notrecode-linear-sync@1.2.0', integrity: 'sha512-abc' }
        const forged = { id: 'forged', version: '2.0.0', source: 'npm:forged@2.0.0', integrity: 'sha512-def' }
        const forgedSig = yield* publisher.sign(PluginIndex.signedPayload({ ...forged, version: '1.0.0' }))
        yield* Ref.set(
          host.body,
          JSON.stringify({
            version: 1,
            plugins: [
              {
                ...signed,
                name: 'Linear sync',
                description: 'Mirror Linear issues into the backlog.',
                pitch: 'Your Linear board, in notrecode.',
                area: 'plugins',
                tags: ['integrations', 'not-a-tag'],
                features: [{ id: 'mirror', title: 'Mirror issues', summary: 'Two-way sync.', surfaces: ['web'] }],
                screenshots: [{ desktop: `${host.url}/shot.png` }],
                signature: { did: publisher.did, sig: yield* publisher.sign(PluginIndex.signedPayload(signed)) },
              },
              {
                ...forged,
                name: 'Forged',
                description: 'A release whose signature covers another version.',
                signature: { did: publisher.did, sig: forgedSig },
              },
              { id: 'plain', name: 'Plain', description: 'No signature.', source: 'github:someone/plain#v1.0.0', version: '1.0.0', recommended: true },
              { id: 'broken', name: 42 },
            ],
          }),
        )
        yield* Ref.set(host.up, false)
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { catalog: { sources: [{ url: `${host.url}/notrecode.catalog.json` }] } } } } } }),
        )
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel

            const down = yield* kernel.invoke(pluginsCatalog, {})
            assert.strictEqual(down.sources[0]?.state, 'unreachable')
            assert.include(down.sources[0]?.detail ?? '', 'notre plugins catalog sources')
            assert.isFalse(down.entries.some(entry => entry.kind === 'index'))

            yield* Ref.set(host.up, true)
            const fresh = yield* kernel.invoke(pluginsCatalog, { refresh: true })
            assert.strictEqual(fresh.sources[0]?.state, 'fresh')
            assert.strictEqual(fresh.sources[0]?.releases, 3)
            assert.include(fresh.sources[0]?.detail ?? '', '1 entry')
            const byId = new Map(fresh.entries.map(entry => [entry.id, entry] as const))
            const linear = byId.get('linear-sync')
            assert.deepInclude(linear, {
              kind: 'index',
              status: 'available',
              install: 'npm:notrecode-linear-sync@1.2.0',
              signature: 'verified',
              signer: publisher.did,
              pitch: 'Your Linear board, in notrecode.',
              area: 'plugins',
              recommended: false,
              listedBy: '127.0.0.1',
            })
            assert.deepStrictEqual(linear?.tags, ['integrations'])
            assert.deepStrictEqual(
              linear?.features.map(feature => feature.id),
              ['mirror'],
            )
            assert.strictEqual(byId.get('forged')?.signature, 'mismatch')
            assert.isNull(byId.get('forged')?.signer ?? null)
            assert.deepInclude(byId.get('plain'), { signature: 'unsigned', recommended: true, install: 'github:someone/plain#v1.0.0' })
            assert.isFalse(byId.has('broken'))
            assert.isNull(byId.get('plugin-manager')?.signature)
            assert.isTrue(byId.get('backlog')?.recommended)
            assert.deepStrictEqual(
              (yield* kernel.invoke(pluginsCatalog, { query: 'linear mirror two-way' })).entries.map(entry => entry.id),
              ['linear-sync'],
            )

            const shot = yield* kernel.invoke(pluginsAsset, { id: 'linear-sync', file: `${host.url}/shot.png` })
            assert.strictEqual(shot.mediaType, 'image/png')
            assert.strictEqual(shot.size, png.length)
            const unnamed = yield* Effect.flip(kernel.invoke(pluginsAsset, { id: 'linear-sync', file: `${host.url}/other.png` }))
            assert.include(unnamed.message, 'not a screenshot the plugin catalog names')

            yield* Ref.set(host.up, false)
            const stale = yield* kernel.invoke(pluginsCatalog, { refresh: true })
            assert.strictEqual(stale.sources[0]?.state, 'stale')
            assert.strictEqual(stale.sources[0]?.fetchedAt, fresh.sources[0]?.fetchedAt)
            assert.isTrue(stale.entries.some(entry => entry.id === 'linear-sync'))
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, identities))),
    boots,
  )

  it.live('reads the NOTREcode repository by default, and carries a copy of it that decodes as a catalog', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      assert.strictEqual(
        PluginIndex.defaultUrl,
        'https://raw.githubusercontent.com/astahmer/notrecode/main/plugins/plugin-manager/registry/notrecode.catalog.json',
      )
      const local = yield* fs.readFileString(new URL('../registry/notrecode.catalog.json', import.meta.url).pathname)
      assert.deepStrictEqual(JSON.parse(yield* PluginIndex.bundled), JSON.parse(local))
      assert.isNotNull(yield* PluginIndex.releasesOf(local))
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, identities))),
  )

  it.live(
    'reads no index when it is turned off',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { catalog: { enabled: false } } } } } }),
        )
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const answer = yield* (yield* Kernel).invoke(pluginsCatalog, {})
            assert.deepStrictEqual(answer.sources, [])
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})
