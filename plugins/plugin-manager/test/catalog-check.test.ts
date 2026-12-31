import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, FileSystem, Path, Ref } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { pluginsCatalog, pluginsCatalogAddSource, pluginsCatalogCheckSource, pluginsCatalogRemoveSource, pluginsCatalogSources } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

// Each test boots a runtime: seconds, not milliseconds.
const boots = 30_000

const release = (id: string, name: string) => ({
  id,
  name,
  description: `${name}.`,
  source: `npm:${id}@1.0.0`,
  version: '1.0.0',
  integrity: 'sha256-feedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeed',
})

/**
 * One catalog source on a local port, with three addresses: `/team/…` a valid catalog, `/next/…` a second one that
 * shares an id with the team, `/down/…` answering 503 and `/html/…` answering a page. Counts the fetches it answered.
 */
const host = Effect.gen(function* () {
  const hits = yield* Ref.make(0)
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  const bodies = {
    team: JSON.stringify({ version: 1, plugins: [release('linear-sync', 'Linear sync')] }),
    next: JSON.stringify({ version: 1, plugins: [release('linear-sync', 'Linear sync'), release('extra', 'Extra tools')] }),
  }
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      yield* Ref.update(hits, each => each + 1)
      if (request.url.startsWith('/down/')) return HttpServerResponse.text('down', { status: 503 })
      if (request.url.startsWith('/private/')) return HttpServerResponse.text('Forbidden', { status: 403 })
      if (request.url.startsWith('/html/')) return HttpServerResponse.text('<html>not a catalog</html>', { contentType: 'text/html' })
      if (request.url.startsWith('/v3/')) return HttpServerResponse.text(JSON.stringify({ version: 3, plugins: [] }), { contentType: 'application/json' })
      if (request.url.startsWith('/v2/'))
        return HttpServerResponse.text(
          JSON.stringify({
            version: 2,
            plugins: [
              {
                id: 'mono',
                name: 'Mono',
                description: 'A plugin that lives in a monorepo.',
                source: 'github:ada/monorepo#v2.0.0',
                version: '2.0.0',
                path: 'plugins/mono',
                integrity: 'sha256-mono',
              },
            ],
            packs: [{ id: 'team-pack', name: 'Team pack', description: 'Our review setup.', source: 'github:ada/packs#v1', version: '1.0.0' }],
          }),
          { contentType: 'application/json' },
        )
      const body = request.url.startsWith('/next/') ? bodies.next : bodies.team

      return HttpServerResponse.text(body, { contentType: 'application/json' })
    }),
  )
  const base = HttpServer.formatAddress(server.address)

  return {
    team: `${base}/team/notrecode.catalog.json`,
    next: `${base}/next/notrecode.catalog.json`,
    down: `${base}/down/notrecode.catalog.json`,
    restricted: `${base}/private/notrecode.catalog.json`,
    html: `${base}/html/catalog.json`,
    v2: `${base}/v2/notrecode.catalog.json`,
    v3: `${base}/v3/notrecode.catalog.json`,
    hits,
  }
})

/**
 * Adding a registry validates it first (registries.md R3): `plugins.catalog.checkSource` fetches the address now, never
 * a cached copy, says how many plugins it lists, which ones this installation does not have and which an earlier
 * source already provides, and writes nothing. A source that does not answer is an answer too, not a refusal.
 */
describe('plugins.catalog.checkSource', () => {
  it.live(
    'previews a registry before it is added: fresh fetch, the new ids, the shadowed ids, and no config write',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const servers = yield* host
        const configFile = path.join(dirs.home, 'config.json')
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(
          configFile,
          JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { catalog: { sources: [{ url: servers.team, name: 'team' }] } } } } } }),
        )
        const before = yield* fs.readFileString(configFile)
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(pluginsCatalog, {})

            const checked = yield* kernel.invoke(pluginsCatalogCheckSource, { url: servers.next })
            assert.strictEqual(checked.source.name, '127.0.0.1')
            assert.strictEqual(checked.source.state, 'fresh')
            assert.strictEqual(checked.source.releases, 2)
            assert.deepStrictEqual(checked.adds, [{ id: 'extra', name: 'Extra tools' }])
            assert.deepStrictEqual(checked.shadowed, [{ id: 'linear-sync', name: 'Linear sync' }])

            // Never a cached copy: a second preview fetches again, so the answer is what the address says now.
            yield* kernel.invoke(pluginsCatalogCheckSource, { url: servers.next })
            assert.strictEqual(yield* Ref.get(servers.hits), 3)

            // A source that answered nothing, and a page that is not a catalog: both preview as unavailable, not as an error.
            const down = yield* kernel.invoke(pluginsCatalogCheckSource, { url: servers.down })
            assert.strictEqual(down.source.state, 'unreachable')
            assert.deepStrictEqual(down.adds, [])
            assert.include(down.source.detail ?? '', 'did not answer')
            const restricted = yield* kernel.invoke(pluginsCatalogCheckSource, { url: servers.restricted })
            assert.strictEqual(restricted.source.state, 'unreachable')
            assert.deepStrictEqual(restricted.adds, [])
            assert.strictEqual(yield* fs.readFileString(configFile), before)
            const html = yield* kernel.invoke(pluginsCatalogCheckSource, { url: servers.html })
            assert.strictEqual(html.source.state, 'unreachable')
            assert.include(html.source.detail ?? '', 'not a plugin catalog')

            // An address the plugin manager can never read is refused with the forms it takes.
            const malformed = yield* Effect.flip(kernel.invoke(pluginsCatalogCheckSource, { url: 'http://example.test/catalog.json' }))
            assert.include(malformed.message, 'not a catalog source')

            // Nothing was written by any preview.
            assert.strictEqual(yield* fs.readFileString(configFile), before)

            // A version 2 document: a release may name a subdirectory, and packs are listed beside plugins.
            const v2 = yield* kernel.invoke(pluginsCatalog, {})
            yield* kernel.invoke(pluginsCatalogAddSource, { url: servers.v2, name: 'v2' })
            const withV2 = yield* kernel.invoke(pluginsCatalog, {})
            assert.deepInclude(
              withV2.entries.find(entry => entry.id === 'mono'),
              { path: 'plugins/mono', integrity: 'sha256-mono', listedBy: 'v2' },
            )
            assert.deepInclude(
              withV2.packs.find(pack => pack.id === 'team-pack'),
              {
                source: 'github:ada/packs#v1',
                version: '1.0.0',
                listedBy: 'v2',
              },
            )
            assert.isAbove(withV2.packs.length, 0)
            yield* kernel.invoke(pluginsCatalogRemoveSource, { source: 'v2' })
            // An unknown version is a row that says so, never a failed page.
            yield* kernel.invoke(pluginsCatalogAddSource, { url: servers.v3, name: 'v3' })
            const rows = yield* kernel.invoke(pluginsCatalogSources, {})
            assert.include(rows.sources.find(each => each.name === 'v3')?.detail ?? '', 'version 1 or 2')
            yield* kernel.invoke(pluginsCatalogRemoveSource, { source: 'v3' })
            assert.isTrue(v2.sources.length >= 1)

            // The preview cached its copy, so adding it afterwards does not fetch it again.
            const hitsBefore = yield* Ref.get(servers.hits)
            yield* kernel.invoke(pluginsCatalogAddSource, { url: servers.next, name: 'next' })
            const after = yield* kernel.invoke(pluginsCatalog, {})
            assert.deepStrictEqual(yield* Ref.get(servers.hits), hitsBefore)
            assert.deepInclude(
              after.entries.find(entry => entry.id === 'extra'),
              {
                listedBy: 'next',
                integrity: 'sha256-feedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeed',
              },
            )
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})
