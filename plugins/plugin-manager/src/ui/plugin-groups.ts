import { PluginTag } from '@notrecode/runtime-contracts/plugin-tag'
import { SettingsCategory, settingsCategoryTitles } from '@notrecode/runtime-contracts/settings-category'
import { Schema } from 'effect'
import type { PluginSummary } from '../contracts.ts'

/**
 * Settings › Plugins' list as data a unit test pins without a page: the plugins under the Settings headings they declare
 * as their area (dshfiles' plugins page groups by category with `on/total`), filtered by where they come from and by
 * status (dshfiles' two segments, VS Code's `@installed` / `@disabled`), by tag (VS Code's `@category:`, GitHub's topic
 * chips) and by the search words.
 */

/** Where a plugin comes from: shipped with NOTREcode, or installed (a package or a file). */
export const PluginOrigin = Schema.Literals(['all', 'builtin', 'installed'])
export type PluginOrigin = typeof PluginOrigin.Type

/** The status segment: every plugin, the ones on, off, or needing attention. */
export const PluginStatusFilter = Schema.Literals(['all', 'on', 'off', 'attention'])
export type PluginStatusFilter = typeof PluginStatusFilter.Type

/** The tag filter: every plugin (`all`), or the ones a manifest tags with it. */
export const PluginTagFilter = Schema.Union([Schema.Literal('all'), PluginTag])
export type PluginTagFilter = typeof PluginTagFilter.Type

interface PluginFilter {
  readonly query: string
  readonly origin: PluginOrigin
  readonly status: PluginStatusFilter
  readonly tag: PluginTagFilter
}

interface PluginGroup {
  readonly area: SettingsCategory
  readonly title: string
  readonly on: number
  readonly total: number
  readonly plugins: ReadonlyArray<PluginSummary>
}

const isOn = (plugin: PluginSummary) => plugin.status !== 'disabled'

const needsAttention = (plugin: PluginSummary) => plugin.status === 'failed' || plugin.missing.length > 0 || plugin.onboarding > 0

const inStatus = (plugin: PluginSummary, status: PluginStatusFilter) =>
  status === 'all' || (status === 'on' ? isOn(plugin) : status === 'off' ? !isOn(plugin) : needsAttention(plugin))

const inOrigin = (plugin: PluginSummary, origin: PluginOrigin) => origin === 'all' || (origin === 'builtin') === (plugin.kind === 'builtin')

const inTag = (plugin: PluginSummary, tag: PluginTagFilter) => tag === 'all' || plugin.tags.includes(tag)

const matchesQuery = (plugin: PluginSummary, query: string) => {
  const haystack = `${plugin.id} ${plugin.name} ${plugin.description} ${plugin.kind} ${plugin.tags.join(' ')}`.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '')
    .every(word => haystack.includes(word))
}

/** The plugins the filters keep, in list order. */
const visible = (plugins: ReadonlyArray<PluginSummary>, filter: PluginFilter): ReadonlyArray<PluginSummary> =>
  plugins.filter(
    plugin => inOrigin(plugin, filter.origin) && inStatus(plugin, filter.status) && inTag(plugin, filter.tag) && matchesQuery(plugin, filter.query),
  )

/** How many each status segment would show under the origin, the tag and the search. */
const counts = (plugins: ReadonlyArray<PluginSummary>, filter: PluginFilter) => {
  const kept = plugins.filter(plugin => inOrigin(plugin, filter.origin) && inTag(plugin, filter.tag) && matchesQuery(plugin, filter.query))
  return {
    all: kept.length,
    on: kept.filter(isOn).length,
    off: kept.filter(plugin => !isOn(plugin)).length,
    attention: kept.filter(needsAttention).length,
  } satisfies Record<PluginStatusFilter, number>
}

/** The tags some plugin carries, in the list's order, each with how many the other filters would keep with it. */
const tagCounts = (plugins: ReadonlyArray<PluginSummary>, filter: PluginFilter): ReadonlyArray<{ readonly tag: PluginTag; readonly count: number }> => {
  const kept = plugins.filter(plugin => inOrigin(plugin, filter.origin) && inStatus(plugin, filter.status) && matchesQuery(plugin, filter.query))
  return PluginTag.literals.flatMap(tag => {
    const count = kept.filter(plugin => plugin.tags.includes(tag)).length
    return count === 0 && filter.tag !== tag ? [] : [{ tag, count }]
  })
}

/** A plugin that declares no area (an installed one) sits under Plugins. */
const areaOf = (plugin: PluginSummary): SettingsCategory => plugin.area ?? 'plugins'

/** The plugins under their headings, in the Settings order; an empty heading is left out. */
const group = (plugins: ReadonlyArray<PluginSummary>): ReadonlyArray<PluginGroup> =>
  SettingsCategory.literals.flatMap(area => {
    const grouped = plugins.filter(plugin => areaOf(plugin) === area)
    return grouped.length === 0 ? [] : [{ area, title: settingsCategoryTitles[area], on: grouped.filter(isOn).length, total: grouped.length, plugins: grouped }]
  })

export class PluginGroups {
  static readonly visible = visible
  static readonly counts = counts
  static readonly tagCounts = tagCounts
  static readonly group = group
  static readonly isOn = isOn
  static readonly needsAttention = needsAttention
}
