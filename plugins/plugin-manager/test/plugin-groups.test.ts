import { assert, describe, it } from '@effect/vitest'
import { PanelUrl } from '@notrecode/web-plugin/url-state'
import type { PluginSummary } from '../src/contracts.ts'
import { managerUrl } from '../src/ui/manager.ts'
import { PluginGroups } from '../src/ui/plugin-groups.ts'

const plugin = (id: string, extra: Partial<PluginSummary> = {}): PluginSummary => ({
  id,
  name: id,
  description: `${id} does a thing`,
  kind: 'builtin',
  status: 'enabled',
  version: '1.0.0',
  source: 'builtin',
  exposes: [],
  calls: [],
  permissions: [],
  missing: [],
  placement: 'local',
  configurable: false,
  area: 'general',
  icon: null,
  screenshots: 0,
  core: false,
  hosts: [],
  tags: [],
  onboarding: 0,
  diagnostics: [],
  ...extra,
})

const fixture = [
  plugin('threads', { tags: ['collaboration'] }),
  plugin('inbox', { status: 'disabled', tags: ['collaboration'] }),
  plugin('budgets', { area: 'advanced', status: 'failed', diagnostics: ['budgets is enabled but serves nothing'], tags: ['agents', 'observability'] }),
  plugin('usage', { area: 'data', tags: ['observability'] }),
  plugin('greeter', { kind: 'installed', source: '/tmp/greeter', area: null, onboarding: 1 }),
  plugin('plugin-manager', { area: 'plugins', core: true }),
]

const all = { query: '', origin: 'all', status: 'all', tag: 'all' } as const

/** What a link carries for Settings › Plugins, outside a panel (a Settings section is one per page). */
const linked = (search: string) => managerUrl.decode({ instance: '', search })

describe('the Plugins list grouped by area (dshfiles plugins page, VS Code @installed @disabled)', () => {
  it('groups by the Settings headings in their order, with on/total per heading; no area reads as Plugins', () => {
    assert.deepStrictEqual(
      PluginGroups.group(fixture).map(group => [group.title, `${group.on}/${group.total}`, group.plugins.map(each => each.id)]),
      [
        ['General', '1/2', ['threads', 'inbox']],
        ['Data', '1/1', ['usage']],
        ['Advanced', '1/1', ['budgets']],
        ['Plugins', '2/2', ['greeter', 'plugin-manager']],
      ],
    )
  })

  it('filters by origin and by status; attention is failed, missing a requirement or setup pending', () => {
    const ids = (filter: Parameters<typeof PluginGroups.visible>[1]) => PluginGroups.visible(fixture, filter).map(each => each.id)
    assert.deepStrictEqual(ids({ ...all, origin: 'installed' }), ['greeter'])
    assert.deepStrictEqual(ids({ ...all, origin: 'builtin', status: 'off' }), ['inbox'])
    assert.deepStrictEqual(ids({ ...all, status: 'attention' }), ['budgets', 'greeter'])
    assert.deepStrictEqual(ids({ ...all, status: 'on', query: 'thing thr' }), ['threads'])
  })

  it('counts each status segment under the origin and the search, so a count says what a click shows', () => {
    assert.deepStrictEqual(PluginGroups.counts(fixture, { ...all, origin: 'builtin' }), { all: 5, on: 4, off: 1, attention: 1 })
  })

  /** Owner r26 #1: tags beyond the five areas, as chips that filter the list and count what each would show. */
  it('filters by tag, counts each tag under the other filters, and a search word matches a tag', () => {
    const ids = (filter: Parameters<typeof PluginGroups.visible>[1]) => PluginGroups.visible(fixture, filter).map(each => each.id)
    assert.deepStrictEqual(ids({ ...all, tag: 'observability' }), ['budgets', 'usage'])
    assert.deepStrictEqual(ids({ ...all, tag: 'collaboration', status: 'on' }), ['threads'])
    assert.deepStrictEqual(ids({ ...all, query: 'observability' }), ['budgets', 'usage'])
    assert.deepStrictEqual(
      PluginGroups.tagCounts(fixture, { ...all, status: 'on' }).map(entry => [entry.tag, entry.count]),
      [
        ['agents', 1],
        ['collaboration', 1],
        ['observability', 2],
      ],
    )
    const tagged = PanelUrl.apply({ search: '', patch: managerUrl.patch({ instance: '', values: { tag: 'agents' } }) })
    assert.strictEqual(linked(tagged).tag, 'agents')
    assert.strictEqual(linked('?p.plugin-manager.tag=shiny').tag, 'all')
  })

  it('round-trips the two filters through the URL, and a bad value reads as the default', () => {
    const search = PanelUrl.apply({ search: '', patch: managerUrl.patch({ instance: '', values: { from: 'installed', status: 'attention' } }) })
    assert.strictEqual(linked(search).from, 'installed')
    assert.strictEqual(linked(search).status, 'attention')
    const bad = linked('?p.plugin-manager.from=store&p.plugin-manager.status=maybe')
    assert.strictEqual(bad.from, 'all')
    assert.strictEqual(bad.status, 'all')
  })
})
