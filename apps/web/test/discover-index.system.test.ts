import { assert, describe, it } from '@effect/vitest'
import { testPublisher } from '@notrecode/relay/testing'
import { makeNodeHttpServer } from '@notrecode/transport'
import type { Page } from '@playwright/test'
import { Effect, Option, Ref, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { paletteRow, platform, seeVisible, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * Discover with the public plugin catalog (marketplace-plan D7, D12), on the real app: the installation points
 * `plugin-manager`'s `catalog.sources` at a static `notrecode.catalog.json` served on a local port, and Discover lists its releases next
 * to the built-ins with the signature verdict on each card (Verified, Unsigned, Signature mismatch), the Not installed
 * segment, and a release page whose screenshot the server fetched. Desktop 1280 and phone 390, whose widths `menu-boxes`
 * checks; screenshots with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const openDiscover = (page: Page) => paletteRow({ page, query: 'Open Discover', value: 'action:panel.open:discover' })

/** The filter boxes on screen: in the column, or on a phone in the sheet behind the toolbar's Filters button. */
const boxes = (viewport: Viewport) => (viewport.touch === true ? '[data-part="discover-sheet"]' : '[data-part="discover-filters"]')

const click = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

/** Checks or clears one box, opening and applying the sheet around it on a phone. */
const pick = (page: Page, viewport: Viewport, option: string) =>
  Effect.gen(function* () {
    const phone = viewport.touch === true
    if (phone) yield* click(page, '#discover-filters-toggle')
    yield* click(page, `${boxes(viewport)} ${option}`)
    if (phone) yield* click(page, '[data-part="discover-sheet-apply"]')
  })

const payload = (release: { readonly id: string; readonly version: string; readonly source: string; readonly integrity: string }) => ({
  id: release.id,
  version: release.version,
  source: release.source,
  integrity: release.integrity,
})

/** The publisher's screenshot: a PNG of one pixel. */
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** The index a publisher would commit: one signed release with a screenshot, one forged, one unsigned and recommended. */
const indexHost = Effect.gen(function* () {
  const publisher = yield* testPublisher
  const shot = yield* Effect.fromResult(Base64.decode(pixel))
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

describe('web: Discover with the public catalog', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists index releases with their signature verdict, filters to Not installed, and opens a release page with its screenshot',
      () =>
        Effect.gen(function* () {
          const index = yield* indexHost
          const { paths, open, invoke, pageErrors } = yield* openLiveSession('[]')
          yield* invoke('plugins.configure', { id: 'plugin-manager', config: { catalog: { sources: [{ url: index.url }] } } })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `discover-index-${viewport.name}-${name}.png`)
            yield* openDiscover(page)
            yield* seeVisible(page, '#discover-plugins', 15_000)
            yield* seeVisible(page, '#discover-plugins li[data-plugin="linear-sync"] [data-signature="verified"]')
            yield* seeVisible(page, '#discover-plugins li[data-plugin="jira-bridge"] [data-signature="mismatch"]')
            yield* seeVisible(page, '#discover-plugins li[data-plugin="sentry-triage"] [data-signature="unsigned"]')

            yield* pick(page, viewport, '[data-filter-option="available"]')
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
      liveTimeout,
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
          /** Releases the team catalog starts listing after the first read, so a refresh has something to report. */
          const arrived = yield* Ref.make<ReadonlyArray<string>>([])
          yield* server.serve(
            Effect.gen(function* () {
              const request = yield* HttpServerRequest.HttpServerRequest
              const key = request.url.split('/')[1] ?? ''
              const body = bodies.get(key)
              if (body === undefined) return HttpServerResponse.text('down', { status: 503 })
              if (key !== 'team') return HttpServerResponse.text(body, { contentType: 'application/json' })
              const team = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ plugins: Schema.Array(Schema.Json) })))(body)
              if (Option.isNone(team)) return HttpServerResponse.text('not a catalog', { status: 500 })
              const added = (yield* Ref.get(arrived)).map(id => release(id, id, `${id}.`))

              return HttpServerResponse.text(JSON.stringify({ version: 1, ...team.value, plugins: [...team.value.plugins, ...added] }), {
                contentType: 'application/json',
              })
            }),
          )
          // A second registry on another host name, so the own host's catalog (named after the host) takes it too.
          const extraServer = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
          const extraBase = HttpServer.formatAddress(extraServer.address).replace('127.0.0.1', 'localhost')
          yield* extraServer.serve(
            Effect.map(HttpServerRequest.HttpServerRequest, () =>
              HttpServerResponse.text(
                JSON.stringify({
                  version: 1,
                  plugins: [release('budgeter', 'Budgeter', 'A budget for every agent run, with a warning before it runs out.')],
                }),
                { contentType: 'application/json' },
              ),
            ),
          )
          const { paths, open, invoke, pageErrors } = yield* openLiveSession('[]')
          yield* invoke('plugins.configure', {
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
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `discover-sources-${viewport.name}-${name}.png`)
            yield* openDiscover(page)
            yield* seeVisible(page, '#discover-plugins', 15_000)
            yield* seeVisible(page, '#discover-plugins li[data-plugin="sentry-triage"] [data-plugin-catalog="community"]')
            yield* seeVisible(page, '#discover-plugins li[data-plugin="linear-sync"] [data-plugin-catalog="team"]')
            // Not installed: the releases only the catalogs list, each card naming the catalog it comes from.
            yield* pick(page, viewport, '[data-filter-option="available"]')
            // The Registry facet points at one catalog: only the plugins it lists stay, and the URL says so.
            yield* pick(page, viewport, '[data-filter-group="registries"] [data-filter-option="team"]')
            yield* Effect.promise(() =>
              page.waitForURL(url => url.href.includes('registries=team') && url.href.includes('states=available'), { timeout: 10_000 }),
            )
            yield* seeVisible(page, '#discover-plugins li[data-plugin="linear-sync"]')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#discover-plugins li[data-plugin="sentry-triage"]').count()), 0)
            yield* shoot('01-cards')
            // Clearing the box brings the other catalog's plugin back.
            yield* pick(page, viewport, '[data-filter-group="registries"] [data-filter-option="team"]')
            yield* Effect.promise(() => page.waitForURL(url => !url.href.includes('registries='), { timeout: 10_000 }))
            yield* seeVisible(page, '#discover-plugins li[data-plugin="sentry-triage"]')
            if (viewport.touch === true) yield* Effect.promise(() => page.locator('#discover-filters-toggle').click())
            const catalogs = page.locator(`${boxes(viewport)} [data-filter-group="catalogs"]`).first()
            if (viewport.touch !== true) {
              // A registry is previewed before it is saved: the count, the new ids, then the press that adds it.
              yield* Effect.promise(() => catalogs.locator('#discover-catalog-url').fill(`${extraBase}/notrecode.catalog.json`))
              yield* Effect.promise(() => catalogs.getByRole('button', { name: 'Add', exact: true }).click())
              yield* seeVisible(page, '#discover-source-check', 15_000)
              const preview = yield* Effect.promise(() => page.locator('#discover-source-check').textContent())
              assert.match(preview ?? '', /localhost: 1 plugin · 1 new/u)
              yield* shoot('02-preview')
              yield* Effect.promise(() => catalogs.getByRole('button', { name: 'Add registry' }).click())
              yield* seeVisible(page, '[data-catalog-source="localhost"][data-catalog-state="fresh"]', 15_000)
              yield* Effect.promise(() => catalogs.getByRole('button', { name: 'Remove catalog localhost' }).click())
              yield* Effect.promise(() => page.locator('[data-catalog-source="localhost"]').waitFor({ state: 'detached', timeout: 15_000 }))
              // A third source that does not answer: the preview says why, and adding it anyway is a deliberate press.
              yield* Effect.promise(() => catalogs.locator('#discover-catalog-url').fill(`${base}/mirror/notrecode.catalog.json`))
              yield* Effect.promise(() => catalogs.getByRole('button', { name: 'Add', exact: true }).click())
              yield* seeVisible(page, '#discover-source-check', 15_000)
              yield* Effect.promise(() => catalogs.getByRole('button', { name: 'Add anyway' }).click())
              yield* seeVisible(page, '[data-catalog-source="127.0.0.1"][data-catalog-state="unreachable"]', 15_000)
              yield* seeVisible(page, '#discover-index')
            }
            yield* Effect.promise(() => catalogs.locator('[data-catalog-source="team"]').waitFor())
            yield* shoot('02-catalogs')
            if (viewport.touch !== true) {
              // One catalog refreshes on its own, and the row says what arrived since the copy it replaced.
              yield* Ref.set(arrived, ['budgeter'])
              yield* Effect.promise(() => catalogs.getByRole('button', { name: 'Refresh catalog team' }).click())
              yield* seeVisible(page, '[data-catalog-source="team"] [data-catalog-new="1"]', 15_000)
              yield* shoot('03-arrived')
            }
            if (viewport.touch !== true) {
              yield* Effect.promise(() => catalogs.getByRole('button', { name: 'Remove catalog 127.0.0.1' }).click())
              yield* Effect.promise(() => page.locator('[data-catalog-source="127.0.0.1"]').waitFor({ state: 'detached', timeout: 15_000 }))
            }
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      liveTimeout,
    )
  })
})
