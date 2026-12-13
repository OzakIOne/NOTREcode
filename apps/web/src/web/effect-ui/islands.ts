import { iconMasks } from '@notrecode/web-plugin/icons'
import type { IslandEvents, IslandModule, IslandParams } from './island.ts'
import type { IslandId } from './island-loaders.ts'
import type { KernelClient } from '../kernel-client.ts'
import { ViewTables } from '../view-tables.ts'

/**
 * One island's load: the specifier table (`effect-ui/island-loaders.ts`) is a chunk of its own, fetched with the first
 * island a page opens, so the page carries each entry's id, label, icon and place but none of the `import()`s.
 */
const islandLoader = (id: IslandId) => (): Promise<IslandModule<IslandEvents, KernelClient | IslandParams>> => {
  ViewTables.drewIsland(id)
  return ViewTables.islands().then(table => table.loadIsland(id))
}

/**
 * The core's own web views the shell opens by id (the Effect UI components `effect-ui/island-loaders.ts` loads): a view
 * hands its registry entry (id, label, where it opens) to the shell once, and the shell gives it a palette row, a panel
 * kind in the layout, or a Settings tab. A plugin's view is its plugin's `PanelKind` or `SettingsSection` instead. The component itself loads with the entry's `load`, never at boot
 * (`plans/work/ui-parity.md` W0; `plans/30-effect-ui.md`).
 */
export interface IslandEntry {
  /** The panel kind in the layout and the palette row's key; also the Settings tab's `island:<id>` value. */
  readonly id: string
  readonly label: string
  /** The mask class drawing the entry's glyph (`iconMasks`). */
  readonly icon: string
  /** `settings` opens as its own Settings tab; `panel` opens in the layout, from the palette or `layout.open`. */
  readonly place: 'settings' | 'panel'
  readonly load: () => Promise<IslandModule<IslandEvents, KernelClient | IslandParams>>
}

/**
 * Every registered island. Adding a view is one entry here and one line in `effect-ui/island-loaders.ts`: the layout
 * registers its panel kind (`ShellLayout.registerKinds`), the palette lists its row (`islandActions`), and the shell root
 * mounts it with its panel's params (`shell/children.ts`).
 */
export const islands: ReadonlyArray<IslandEntry> = [
  {
    id: 'discover',
    label: 'Discover',
    icon: iconMasks.search,
    place: 'panel',
    // The catalog is one per installation, so the panel needs no param; two panels still keep their own selected plugin.
    load: islandLoader('discover'),
  },
]
