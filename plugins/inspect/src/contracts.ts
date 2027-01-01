import { defineOperation } from '@notrecode/kernel/operation'
import { ResolvedSource } from '@notrecode/runtime-contracts/config-resolve'
import { SlotName } from '@notrecode/runtime-contracts/ui'
import { Schema } from 'effect'

/**
 * "Why is this here?": where each item of a page region comes from, as one query the web card, the TUI and an agent
 * read alike. Everything it answers is what the shell already knows when it fills a slot (`ui.contributions`), the
 * generation's plugin versions, the plan `operations.explain` shows for `ui.contributions`, and the config layers that
 * switch the plugin on and arrange the region (`web.regions`).
 */

/** The plugin that contributed an item: whether it is loaded, its version and surface hash, and which layer turns it on. */
const PluginProvenance = Schema.Struct({
  id: Schema.String,
  /** Loaded in the current generation. */
  on: Schema.Boolean,
  version: Schema.NullOr(Schema.String),
  /** The generation's fingerprint of what the plugin defines and contributes (not of its code). */
  hash: Schema.NullOr(Schema.String),
  /** The layer that set `<plugin>.enabled`, or `null` when this runtime cannot say (no `config.resolve`). */
  enabledBy: Schema.NullOr(ResolvedSource),
})

/** The contribution that put the item in the slot: a phase of `ui.contributions`, which `operations.explain` lists. */
const ProducedBy = Schema.Struct({
  operation: Schema.String,
  contribution: Schema.NullOr(Schema.String),
  phase: Schema.NullOr(Schema.String),
})

/** How `web.regions` treats the item, and the layer that set the region's arrangement. */
const LayoutProvenance = Schema.Struct({
  hidden: Schema.Boolean,
  first: Schema.Boolean,
  layer: Schema.NullOr(ResolvedSource),
})

export const ItemProvenance = Schema.Struct({
  itemId: Schema.String,
  title: Schema.NullOr(Schema.String),
  /** Where its code comes from: `island @notrecode/goals/ui/goal-row`, `command page.panel.open`. */
  loads: Schema.String,
  rank: Schema.NullOr(Schema.Number),
  plugin: PluginProvenance,
  producedBy: ProducedBy,
  layout: LayoutProvenance,
})
export type ItemProvenance = typeof ItemProvenance.Type

export const RegionProvenance = Schema.Struct({
  regionId: Schema.String,
  /** The plugins' items of the region in contribution order; the shell's own (`core:*`) items are not plugins and are not listed. */
  items: Schema.Array(ItemProvenance),
})
export type RegionProvenance = typeof RegionProvenance.Type

/** One place on the screen a plugin fills: the name `ui.provenance` takes, with what fills it. */
export const RegionEntry = Schema.Struct({
  regionId: Schema.String,
  /** The plugins that fill it, in contribution order, once each. */
  plugins: Schema.Array(Schema.String),
  /** Its item ids, as `ui.provenance` names them. */
  items: Schema.Array(Schema.String),
})
export type RegionEntry = typeof RegionEntry.Type

const RegionList = Schema.Struct({ regions: Schema.Array(RegionEntry) })

/**
 * The shell's `ui.contributions` could not be read, so neither read knows what fills the page. An empty answer would say
 * `no plugin fills a region` about a page nobody looked at, so the failure is its own answer, with the next step.
 */
export class RegionsUnreadable extends Schema.TaggedError<RegionsUnreadable>()('RegionsUnreadable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The pseudo-region of the dock's panel bodies: its items are the panel kinds plugins declare (`PanelKind`). */
export const dockRegion = 'dock.panels'

export const uiProvenance = defineOperation({
  id: 'ui.provenance',
  kind: 'query',
  exposure: ['default'],
  description:
    "Why a page region holds what it holds: for each plugin item of the slot (`thread.composer.dock`, `shell.statusbar`…) the contributing plugin with its version, surface hash and the config layer that turns it on, the contribution of `ui.contributions` that put it there (see `operations.explain { operation: 'ui.contributions' }`), and whether `web.regions` hides it or draws it first. `itemId` narrows to one item, and `ui.regions` lists the region names with the plugins that fill each for a caller that knows none. Read-only: an agent asked to change a place on the screen uses it to find the plugin that draws it. Fails with RegionsUnreadable when the shell cannot be read at all: an empty item list never means that.",
  input: Schema.Struct({
    regionId: SlotName.annotate({
      description: 'The region (slot) name, as `data-ui-region` carries it: `thread.composer.dock`; `dock.panels` for the panel kinds the dock draws.',
    }),
    itemId: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'One item id of that region (`goals.row`), or a panel kind of `dock.panels`.' })),
  }),
  output: RegionProvenance,
  error: RegionsUnreadable,
})

export const uiRegions = defineOperation({
  id: 'ui.regions',
  kind: 'query',
  exposure: ['default'],
  description:
    'The places on the screen a plugin fills: each region name `ui.provenance` takes (`thread.composer.dock`, `shell.statusbar`…, and `dock.panels` for the panel kinds the dock draws) with the plugins that fill it and its item ids, so a caller that does not know a region name never stops at one. Read-only: an agent asked to change a place on the screen starts here, then asks `ui.provenance { regionId }` for the plugin behind it. Fails with RegionsUnreadable when the shell cannot be read at all: an empty answer never means that.',
  input: Schema.Struct({}),
  output: RegionList,
  error: RegionsUnreadable,
})

export class HideFailed extends Schema.TaggedError<HideFailed>()('HideFailed', { message: Schema.String, hint: Schema.String }) {}

export const inspectHide = defineOperation({
  id: 'inspect.hide',
  kind: 'mutation',
  exposure: ['ui'],
  description:
    'Hide one item of a page region, or show it again with `hidden: false`, by writing `web.regions` in the installation config: every open page follows. Runs only when the person asked.',
  input: Schema.Struct({
    regionId: SlotName.annotate({ description: 'The region (slot) name: `thread.composer.dock`.' }),
    itemId: Schema.NonEmptyString.annotate({ description: 'The item id in that region: `goals.row`.' }),
    hidden: Schema.Boolean.annotate({ description: '`true` hides the item, `false` shows it again.' }),
  }),
  output: Schema.Struct({ regionId: Schema.String, hidden: Schema.Array(Schema.String) }),
  error: HideFailed,
})

export const operations = [uiProvenance, uiRegions, inspectHide]
