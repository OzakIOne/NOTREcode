import { Participants } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { configResolve, type ResolvedSource } from '@notrecode/runtime-contracts/config-resolve'
import type { UiContribution } from '@notrecode/runtime-contracts/ui'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { Effect, Option, Schema } from 'effect'
import { dockRegion, HideFailed, type ItemProvenance, type RegionEntry, type RegionProvenance, RegionsUnreadable } from './contracts.ts'

type SlotItem = Extract<UiContribution, { readonly _tag: 'SlotItem' }>
type PanelKind = Extract<UiContribution, { readonly _tag: 'PanelKind' }>

/**
 * What a failed `ui.contributions` read says about a plugin: `involved` names the plugins a generation refused over
 * their contributions, and `plugin` names the one a fault was raised for. Both absent for a read that simply found
 * nobody serving the operation, which is a fact about the runtime, not about a plugin.
 */
type ReadCause = {
  readonly _tag: string
  readonly involved?: ReadonlyArray<string> | undefined
  readonly plugin?: string | undefined
}

/** The plugin a failed read names, when its error knows one. */
const pluginOf = (cause: ReadCause): string | undefined => cause.involved?.[0] ?? cause.plugin

/**
 * A failed `ui.contributions` read as the answer it is: a typed error with the next step. It used to answer an empty
 * list, so the CLI said `no plugin fills a region` about a page nothing had read. It names the plugin whose
 * contributions could not be read when the error knows it, and otherwise the check that shows the server this call
 * reached: inspect serves this very call, so it is never the plugin to turn on.
 */
const unreadable = (cause: ReadCause) => {
  const plugin = pluginOf(cause)
  return new RegionsUnreadable({
    message:
      plugin === undefined
        ? `could not read the page's regions: ui.contributions answered ${cause._tag}`
        : `could not read the page's regions: the contributions of ${plugin} could not be read (${cause._tag})`,
    hint:
      plugin === undefined
        ? 'Run `notre server status` to see the server this call reached, and ask again once it is up.'
        : `Check ${plugin}: \`notre plugins info ${plugin}\` says what it needs to load, and \`notre plugins enable ${plugin}\` turns it back on.`,
  })
}

/** `web.regions`: per region, the item ids hidden and the ones drawn first (the `web` built-in's Schema). */
const RegionLayout = Schema.Record(
  Schema.String,
  Schema.Struct({
    hidden: Schema.optionalKey(Schema.Array(Schema.String)),
    order: Schema.optionalKey(Schema.Array(Schema.String)),
    shown: Schema.optionalKey(Schema.Array(Schema.String)),
    destinations: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    views: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
)
type RegionLayout = typeof RegionLayout.Type
const decodeRegions = Schema.decodeUnknownOption(RegionLayout)

const regionsKey = 'web.regions'

/** One setting with the layer it came from; none when this kernel has no `config.resolve` or the key is unknown. */
const resolved = Effect.fn('setting resolve')(function* (key: string) {
  const kernel = yield* Kernel
  const known = yield* Effect.option(kernel.operation(configResolve.id))
  if (Option.isNone(known)) return Option.none<{ readonly value: Schema.Json; readonly source: ResolvedSource }>()
  return yield* kernel.invoke(configResolve, { key }).pipe(
    Effect.map(setting => Option.some({ value: setting.value, source: setting.source })),
    Effect.orElseSucceed(() => Option.none()),
  )
})

const loadsOf = (item: SlotItem | PanelKind): string => {
  const source = item.source
  if (source._tag === 'Island') return `island ${source.module}`
  if (source._tag === 'Command') return `command ${source.command}`
  return `${source._tag.toLowerCase()} ${source.path}`
}

/** Every plugin item of one region, with where it came from. */
export const regionProvenance = Effect.fn('region provenance')(function* (input: { readonly regionId: string; readonly itemId?: string | undefined }) {
  const kernel = yield* Kernel
  const dock = input.regionId === dockRegion
  const entries = yield* kernel.invoke(uiContributions, dock ? {} : { slot: input.regionId }).pipe(Effect.mapError(unreadable))
  const items = entries.filter(
    (entry): entry is SlotItem | PanelKind =>
      (dock ? entry._tag === 'PanelKind' : entry._tag === 'SlotItem' && entry.slot === input.regionId) &&
      (input.itemId === undefined || entry.id === input.itemId),
  )
  const generation = yield* kernel.generation
  const steps = yield* kernel.explain(uiContributions).pipe(
    Effect.map(plan => plan.steps),
    Effect.orElseSucceed(() => []),
  )
  const regions = yield* resolved(regionsKey)
  const layout = Option.flatMap(regions, setting => decodeRegions(setting.value)).pipe(Option.getOrElse((): RegionLayout => ({})))[input.regionId]
  const enabledBy = new Map(
    yield* Effect.forEach(
      new Set(items.map(item => item.plugin)),
      plugin =>
        Effect.map(resolved(`${plugin}.enabled`), (setting): readonly [string, ResolvedSource | null] => [
          plugin,
          Option.getOrNull(Option.map(setting, found => found.source)),
        ]),
      { concurrency: 'unbounded' },
    ),
  )

  const described = items.map((item): ItemProvenance => {
    const loaded = generation.plugins.find(plugin => plugin.id === item.plugin)
    const step = steps.find(candidate => candidate.plugin === item.plugin && candidate.contribution.startsWith(`${item.plugin}/ui-${item.plugin}`))
    return {
      itemId: item.id,
      title: item.title ?? null,
      loads: loadsOf(item),
      rank: item._tag === 'SlotItem' ? (item.rank ?? null) : null,
      plugin: {
        id: item.plugin,
        on: loaded !== undefined,
        version: loaded?.version ?? null,
        hash: loaded?.hash ?? null,
        enabledBy: enabledBy.get(item.plugin) ?? null,
      },
      producedBy: { operation: uiContributions.id, contribution: step?.contribution ?? null, phase: step?.phase ?? null },
      layout: {
        hidden: (layout?.hidden ?? []).includes(item.id),
        first: (layout?.order ?? []).includes(item.id),
        layer: Option.getOrNull(Option.map(regions, setting => setting.source)),
      },
    }
  })
  return { regionId: input.regionId, items: described } satisfies RegionProvenance
})

/** The region a contribution fills: the slot its `SlotItem` names, `dock.panels` for a panel kind, none for any other kind. */
const regionOf = (entry: UiContribution): string | undefined => {
  if (entry._tag === 'SlotItem') return entry.slot
  return entry._tag === 'PanelKind' ? dockRegion : undefined
}

/**
 * Every region a plugin fills, with the plugins and item ids of each: the way in for a caller that was told where a
 * place on the screen is but not what the page calls that region.
 */
export const regionList = Effect.fn('region list')(function* () {
  const kernel = yield* Kernel
  const entries = yield* kernel.invoke(uiContributions, {}).pipe(Effect.mapError(unreadable))
  const byRegion = new Map<string, { readonly plugins: Array<string>; readonly items: Array<string> }>()
  for (const entry of entries) {
    const regionId = regionOf(entry)
    if (regionId === undefined) continue
    const region = byRegion.get(regionId) ?? { plugins: [], items: [] }
    if (!region.plugins.includes(entry.plugin)) region.plugins.push(entry.plugin)
    region.items.push(entry.id)
    byRegion.set(regionId, region)
  }
  const regions = [...byRegion]
    .map(([regionId, region]): RegionEntry => ({ regionId, plugins: region.plugins, items: region.items }))
    .sort((left, right) => (left.regionId < right.regionId ? -1 : left.regionId > right.regionId ? 1 : 0))

  return { regions }
})

/**
 * Hides one region item (or shows it again) in `web.regions` at the installation layer, keeping every other region's
 * arrangement as it was. `config.set` lives in the config plugin, which this plugin cannot import (it depends on the
 * runtime that ships this one), so it is called by id with the encoded value.
 */
export const hideItem = Effect.fn('region item hide')(function* (input: { readonly regionId: string; readonly itemId: string; readonly hidden: boolean }) {
  const kernel = yield* Kernel
  const current = Option.flatMap(yield* resolved(regionsKey), setting => decodeRegions(setting.value)).pipe(Option.getOrElse((): RegionLayout => ({})))
  const region = current[input.regionId] ?? {}
  const others = (region.hidden ?? []).filter(id => id !== input.itemId)
  const hidden = input.hidden ? [...others, input.itemId] : others
  const next: RegionLayout = { ...current, [input.regionId]: { ...region, hidden } }
  yield* Participants.asPartOf('inspect')(kernel.invokeEncoded('config.set', { key: regionsKey, value: Schema.encodeSync(RegionLayout)(next) })).pipe(
    Effect.mapError(
      error =>
        new HideFailed({
          message: `Could not write ${regionsKey}: ${error._tag}`,
          hint: `Hide it from Settings › Page regions, or run \`notre config set ${regionsKey}\`.`,
        }),
    ),
  )

  return { regionId: input.regionId, hidden }
})
