import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@notrecode/federation/identity'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { makeNodeHttpServer } from '@notrecode/transport'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import * as SecureRandom from 'effect/crypto/SecureRandom'
import * as Signature from 'effect/crypto/Signature'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { fill, openSession, platform, pressKey, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Discover with the public plugin catalog (marketplace-plan D7, D12), on the real app: the installation points
 * `plugin-manager`'s `catalog.sources` at a static `notrecode.catalog.json` served on a local port, and Discover lists its releases next
 * to the built-ins with the signature verdict on each card (Verified, Unsigned, Signature mismatch), the Not installed
 * segment, and a release page whose screenshot the server fetched. Desktop 1280 and phone 390; screenshots with
 * `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** Opens the palette by keyboard and runs the row this panel's label names. */
const openDiscover = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeVisible(page, '#palette-input')
    yield* fill(page, '#palette-input', 'Open Discover')
    yield* Effect.promise(() => page.locator('#palette-list [role="option"]', { hasText: 'Open Discover' }).first().click())
  })

const asked = Schema.Struct({ server: Schema.String, token: Schema.String })

const door = (page: Page) =>
  Effect.gen(function* () {
    const askedFor = yield* Effect.promise(async () => ({
      server: await page.locator('meta[name="notrecode-server"]').getAttribute('content'),
      token: await page.locator('meta[name="notrecode-token"]').getAttribute('content'),
    }))
    const { server, token } = yield* Schema.decodeUnknownEffect(asked)(askedFor)

    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

const payload = (release: { readonly id: string; readonly version: string; readonly source: string; readonly integrity: string }) => ({
  id: release.id,
  version: release.version,
  source: release.source,
  integrity: release.integrity,
})

/** The index a publisher would commit: one signed release with a screenshot, one forged, one unsigned and recommended. */
const indexHost = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const keys = yield* KeyIdentities
  const publisher = yield* keys.generate
  const shot = yield* fs.readFile(path.resolve(import.meta.dirname, '..', 'artifacts', 'backlog-desktop-01-board.png'))
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  const url = HttpServer.formatAddress(server.address)
  const linear = { id: 'linear-sync', version: '1.2.0', source: 'npm:notrecode-linear-sync@1.2.0', integrity: 'sha512-Zm9v' }
  const forged = { id: 'jira-bridge', version: '0.4.0', source: 'npm:notrecode-jira-bridge@0.4.0', integrity: 'sha512-YmFy' }
  const body = JSON.stringify({
    version: 1,
    plugins: [
      {
        ...linear,
        name: 'Linear sync',
        description: 'Mirror Linear issues into the backlog.',
        pitch: 'Your Linear issues mirrored into the backlog both ways: titles, states and comments.',
        area: 'plugins',
        tags: ['integrations', 'collaboration'],
        useCases: ['Triage Linear issues next to the agent runs that fix them.'],
        features: [
          { id: 'mirror', title: 'Two-way mirror', summary: 'Titles, states and comments follow both ways.', surfaces: ['web', 'cli'] },
          { id: 'link', title: 'Link a run to an issue', summary: 'A thread names the issue it closes.', surfaces: ['web'] },
        ],
        screenshots: [{ desktop: `${url}/linear-desktop.png` }],
        signature: { did: publisher.did, sig: yield* publisher.sign(payload(linear)) },
      },
      {
        ...forged,
        name: 'Jira bridge',
        description: 'Jira tickets as backlog items.',
        pitch: 'Jira tickets as backlog items, read-only.',
        tags: ['integrations'],
        signature: { did: publisher.did, sig: yield* publisher.sign(payload({ ...forged, version: '0.3.0' })) },
      },
      {
        id: 'sentry-triage',
        name: 'Sentry triage',
        description: 'New Sentry issues open a thread.',
        pitch: 'A new Sentry issue opens a thread with the stack trace attached.',
        source: 'github:someone/sentry-triage#v0.2.0',
        version: '0.2.0',
        tags: ['observability', 'integrations'],
        recommended: true,
      },
    ],
  })
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest

      if (request.url === '/linear-desktop.png') return HttpServerResponse.uint8Array(shot, { contentType: 'image/png' })
      return HttpServerResponse.text(body, { contentType: 'application/json' })
    }),
  )

  return { url: `${url}/notrecode.catalog.json` }
})

const identities = KeyIdentities.layer.pipe(Layer.provide(Signature.layerWebCrypto), Layer.provide(SecureRandom.layerWebCrypto))

describe('web: Discover with the public catalog', () => {
  it.layer(Layer.merge(platform, identities), { excludeTestServices: true })(it => {
    it.effect(
      'lists index releases with their signature verdict, filters to Not installed, and opens a release page with its screenshot',
      () =>
        Effect.gen(function* () {
          const index = yield* indexHost
          const { paths, open, pageErrors } = yield* openSession('[]')
          let configured = false
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `discover-index-${viewport.name}-${name}.png`)
            if (!configured) {
              const call = yield* door(page)
              yield* call('plugins.configure', { id: 'plugin-manager', config: { catalog: { sources: [{ url: index.url }] } } })
              configured = true
            }
            yield* openDiscover(page)
            yield* seeVisible(page, '#discover-plugins', 15_000)
            yield* seeVisible(page, '#discover-plugins li[data-plugin="linear-sync"] [data-signature="verified"]')
            yield* seeVisible(page, '#discover-plugins li[data-plugin="jira-bridge"] [data-signature="mismatch"]')
            yield* seeVisible(page, '#discover-plugins li[data-plugin="sentry-triage"] [data-signature="unsigned"]')
            const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - globalThis.innerWidth))
            assert.isAtMost(overflow, 0, `Discover does not scroll sideways (${overflow} px over)`)

            // The boxes sit in the column, or behind the toolbar's Filters button on a phone.
            if (viewport.touch === true) yield* Effect.promise(() => page.locator('#discover-filters-toggle').click())
            yield* Effect.promise(() => page.locator('[data-filter-option="available"]:visible').first().click())
            if (viewport.touch === true) yield* Effect.promise(() => page.locator('[data-part="discover-sheet-apply"]').click())
            // linear-sync was already listed before the click, so only the URL tells the filter has been applied.
            yield* Effect.promise(() => page.waitForURL(url => url.href.includes('states=available'), { timeout: 10_000 }))
            yield* seeVisible(page, '#discover-plugins li[data-plugin="linear-sync"]')
            yield* shoot('01-available')

            yield* Effect.promise(() => page.locator('#discover-open-linear-sync').click())
            yield* seeVisible(page, '#discover-detail')
            yield* seeVisible(page, '#discover-shots img', 10_000)
            yield* seeVisible(page, '#discover-toggle[data-install="linear-sync"]')
            yield* shoot('02-release')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      180_000,
    )

    it.effect(
      'with two catalogs and one down, cards name their catalog and the Catalogs group adds and removes a source',
      () =>
        Effect.gen(function* () {
          const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
          const base = HttpServer.formatAddress(server.address)
          const release = (id: string, name: string, pitch: string) => ({
            id,
            name,
            description: pitch,
            pitch,
            source: `npm:${id}@1.0.0`,
            version: '1.0.0',
            tags: ['integrations'],
          })
          const team = { version: 1, plugins: [release('linear-sync', 'Linear sync', 'Your Linear issues mirrored into the backlog.')] }
          const community = {
            version: 1,
            plugins: [
              release('linear-sync', 'Linear sync (fork)', 'A fork the team catalog shadows.'),
              release('sentry-triage', 'Sentry triage', 'A new Sentry issue opens a thread with the stack trace attached.'),
            ],
          }
          const bodies = new Map([
            ['team', JSON.stringify(team)],
            ['community', JSON.stringify(community)],
          ])
          yield* server.serve(
            Effect.map(HttpServerRequest.HttpServerRequest, request => {
              const body = bodies.get(request.url.split('/')[1] ?? '')
              return body === undefined ? HttpServerResponse.text('down', { status: 503 }) : HttpServerResponse.text(body, { contentType: 'application/json' })
            }),
          )
          const { paths, open, pageErrors } = yield* openSession('[]')
          let configured = false
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `discover-sources-${viewport.name}-${name}.png`)
            if (!configured) {
              const call = yield* door(page)
              yield* call('plugins.configure', {
                id: 'plugin-manager',
                config: {
                  catalog: {
                    sources: [
                      { url: `${base}/team/notrecode.catalog.json`, name: 'team' },
                      { url: `${base}/community/notrecode.catalog.json`, name: 'community' },
                    ],
                  },
                },
              })
              configured = true
            }
            yield* openDiscover(page)
            yield* seeVisible(page, '#discover-plugins', 15_000)
            yield* seeVisible(page, '#discover-plugins li[data-plugin="sentry-triage"] [data-plugin-catalog="community"]')
            yield* seeVisible(page, '#discover-plugins li[data-plugin="linear-sync"] [data-plugin-catalog="team"]')
            const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - globalThis.innerWidth))
            assert.isAtMost(overflow, 0, `Discover does not scroll sideways (${overflow} px over)`)
            // Not installed: the releases only the catalogs list, each card naming the catalog it comes from.
            if (viewport.touch === true) yield* Effect.promise(() => page.locator('#discover-filters-toggle').click())
            yield* Effect.promise(() => page.locator('[data-filter-option="available"]:visible').first().click())
            if (viewport.touch === true) yield* Effect.promise(() => page.locator('[data-part="discover-sheet-apply"]').click())
            yield* seeVisible(page, '#discover-plugins li[data-plugin="sentry-triage"]')
            yield* shoot('01-cards')
            if (viewport.touch === true) yield* Effect.promise(() => page.locator('#discover-filters-toggle').click())
            const catalogs = page.locator('[data-filter-group="catalogs"]:visible').first()
            if (viewport.touch !== true) {
              // A third source that does not answer: one quiet row and one line above the grid, never a failed page.
              yield* Effect.promise(() => catalogs.locator('#discover-catalog-url').fill(`${base}/mirror/notrecode.catalog.json`))
              yield* Effect.promise(() => catalogs.getByRole('button', { name: 'Add' }).click())
              yield* seeVisible(page, '[data-catalog-source="127.0.0.1"][data-catalog-state="unreachable"]', 15_000)
              yield* seeVisible(page, '#discover-index')
            }
            yield* seeVisible(page, '[data-catalog-source="team"]:visible')
            yield* Effect.promise(() => catalogs.scrollIntoViewIfNeeded())
            yield* shoot('02-catalogs')
            if (viewport.touch !== true) {
              yield* Effect.promise(() => catalogs.getByRole('button', { name: 'Remove catalog 127.0.0.1' }).click())
              yield* Effect.promise(() => page.locator('[data-catalog-source="127.0.0.1"]').waitFor({ state: 'detached', timeout: 15_000 }))
            }
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      180_000,
    )
  })
})
