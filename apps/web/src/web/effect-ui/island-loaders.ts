import type { IslandEvents, IslandModule, IslandParams } from './island.ts'
import type { KernelClient } from '../kernel-client.ts'

/**
 * Where each island's component lives: the `load` half of every registry entry (`effect-ui/islands.ts`), in a chunk of
 * its own. The entry stays in the page — the shell needs every id, label, icon and place before the first render — but
 * the twenty specifiers and their `.then` shapes do not: they load once, with the first island a page opens, and the
 * component itself loads after them (`test/bundle-budget.test.ts` pins that no component rides along with the page).
 */

/** One island's module, as every entry declares it: the component and its events, side by side. */
type IslandLoad = () => Promise<IslandModule<IslandEvents, KernelClient | IslandParams>>

/** Every registered island's specifier, by the entry's `id`. Vite turns each `import()` into that island's own chunk. */
const loaders = {
  discover: () => import('../views/discover-component.ts'),
} as const satisfies Readonly<Record<string, IslandLoad>>

/** The island ids this table can load: the registry's `id` values (`effect-ui/islands.ts`). */
export type IslandId = keyof typeof loaders

const isIslandId = (id: string): id is IslandId => Object.hasOwn(loaders, id)

/** One island's module, by its registry id; an id this build has no island for refuses (a newer page asked an older table). */
export const loadIsland = (id: string): Promise<IslandModule<IslandEvents, KernelClient | IslandParams>> =>
  isIslandId(id) ? loaders[id]() : Promise.reject(new Error(`this build has no island ${id}`))
