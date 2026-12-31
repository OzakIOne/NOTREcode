// @vitest-environment happy-dom
import { Story } from '@effect/ui/testing'
import { afterEach, assert, describe, it } from '@effect/vitest'
import { PanelUrl } from '@notrecode/web-plugin/url-state'
import { Effect } from 'effect'
import { DiscoverMessage, DiscoverNoDeps, discoverUrl, LoadCatalog, LoadSteps } from '../src/ui/discover/discover.ts'

/**
 * Discover keeps its shareable view state in its own panel URL (`p.discover.*`, plugin rule 7 and 8): the plugin page it
 * has open, the search, the layout, the grouping and the filter boxes. A choice writes it, Back hands the panel the
 * address bar's values again, and a reload boots on them.
 */

const search = () => globalThis.location.search

/** A fresh panel on the address bar as it stands, with its first reads answered. */
const opened = () =>
  Effect.map(Story.make(DiscoverNoDeps, {}), panel =>
    panel
      .resolve(discoverUrl.reading, Effect.runSync(discoverUrl.read))
      .resolve(LoadCatalog, DiscoverMessage.CatalogLoaded({ entries: [] }))
      .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] })),
  )

afterEach(() => globalThis.history.replaceState(null, '', '/'))

describe('Discover in the URL', () => {
  it.effect('the plugin page it has open, Back closing it, and a reload opening it again', () =>
    Effect.gen(function* () {
      const panel = yield* opened()
      panel.send(DiscoverMessage.Selected({ id: 'goals' })).expectHas(discoverUrl.save({ plugin: 'goals' }, 'push'))
      Effect.runSync(discoverUrl.write({ plugin: 'goals' }, 'push'))
      panel.resolve(discoverUrl.writing, undefined)
      assert.include(search(), 'p.discover.plugin=goals')

      globalThis.history.replaceState(null, '', '/')
      panel.send(DiscoverMessage.ReadUrl(Effect.runSync(discoverUrl.read)))
      assert.isNull(panel.model.selected)

      globalThis.history.replaceState(null, '', '/?p.discover.plugin=backlog')
      const reloaded = yield* opened()
      assert.strictEqual(reloaded.model.selected, 'backlog')
    }),
  )

  it.effect('the search and the filter boxes, Back to an earlier search, and a reload putting both back', () =>
    Effect.gen(function* () {
      const panel = yield* opened()
      panel.send(DiscoverMessage.Searched({ query: 'linear' })).expectHas(discoverUrl.save({ q: 'linear' }))
      Effect.runSync(discoverUrl.write({ q: 'linear' }))
      panel.resolve(discoverUrl.writing, undefined)
      assert.include(search(), 'p.discover.q=linear')
      panel.send(DiscoverMessage.FilterPicked({ facet: 'categories', value: 'integrations' }))
      panel.resolve(discoverUrl.writing.make({ texts: { categories: 'integrations' }, mode: 'replace' }), undefined)
      assert.deepInclude(panel.model, { categories: ['integrations'] })

      globalThis.history.replaceState(null, '', '/?p.discover.q=git')
      panel.send(DiscoverMessage.ReadUrl(Effect.runSync(discoverUrl.read)))
      assert.deepInclude(panel.model, { query: 'git', categories: [] })

      globalThis.history.replaceState(null, '', '/?p.discover.q=review&p.discover.categories=agents&p.discover.states=off&p.discover.badges=verified')
      panel.send(DiscoverMessage.ReadUrl(Effect.runSync(discoverUrl.read)))
      const filters = { query: 'review', categories: ['agents'], states: ['off'], badges: ['verified'] }
      assert.deepInclude(panel.model, filters)
      const reloaded = yield* opened()
      assert.deepInclude(reloaded.model, filters)
    }),
  )

  it.effect('the layout and the grouping, the default written as no parameter, and a reload putting them back', () =>
    Effect.gen(function* () {
      const panel = yield* opened()
      panel.send(DiscoverMessage.LayoutPicked({ layout: 'list' })).expectHas(discoverUrl.save({ layout: 'list' }))
      panel.resolve(discoverUrl.writing, undefined)
      panel.send(DiscoverMessage.GroupPicked({ group: 'state' })).expectHas(discoverUrl.save({ group: 'state' }))
      panel.resolve(discoverUrl.writing, undefined)
      assert.deepInclude(discoverUrl.patch({ instance: '', values: { layout: 'grid' } }), { 'p.discover.layout': null })

      globalThis.history.replaceState(null, '', '/?p.discover.layout=list&p.discover.group=category')
      const reloaded = yield* opened()
      assert.deepInclude(reloaded.model, { layout: 'list', group: 'category' })
    }),
  )

  it.effect('two panels write under their own names, so one panel’s open plugin is not the other’s', () =>
    Effect.sync(() => {
      const first = discoverUrl.patch({ instance: 'p1', values: { plugin: 'goals', q: 'kanban' } })
      const second = discoverUrl.patch({ instance: 'p2', values: { plugin: 'backlog' } })
      assert.deepInclude(first, { 'p.discover.p1.plugin': 'goals', 'p.discover.p1.q': 'kanban' })
      assert.deepInclude(second, { 'p.discover.p2.plugin': 'backlog' })
      const search = [first, second].reduce((at, patch) => PanelUrl.apply({ search: at, patch }), '')
      assert.strictEqual(discoverUrl.decode({ instance: 'p1', search }).plugin, 'goals')
      assert.strictEqual(discoverUrl.decode({ instance: 'p2', search }).plugin, 'backlog')
      assert.strictEqual(discoverUrl.decode({ instance: 'p2', search }).q, '')
    }),
  )
})
