import { DevTools } from '@effect/ui-devtools'
import { Layer } from 'effect'

/**
 * Effect UI's inspector overlay for one island, wired to the loopback DevTools server `vite dev` starts with
 * `NOTRECODE_EFFECT_UI_DEVTOOLS=1` (`src/vite-config.ts`): the overlay shows the island's message log, its Model at each
 * entry with what changed, and time travel, and that server hands the same to an MCP client. The package's own WebMCP
 * bridge is off: `plugins/webmcp` is the only way an agent drives this page.
 *
 * Only an `import()` behind `import.meta.env.DEV` reaches this module (`effect-ui/island.ts`), so no bundle carries it.
 */
export const islandDevtools: Layer.Layer<never> = DevTools.layer({ webMcp: false })
