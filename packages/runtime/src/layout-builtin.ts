import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { pluginPackageRoot } from './package-root.ts'

/**
 * The layout (`docklayout.*`, `docklayout.presets.*`) and the UI plugins contribute (`ui.contributions`,
 * `ui.module`). On by default: it creates two small SQLite tables once and does nothing until a client reads or saves
 * a layout. Imported lazily, so a boot that never serves a UI evaluates only the contracts it lists.
 */
/**
 * Built-in plugins that ship a `ui/` folder, by plugin id → package. `ui.module` serves files only under a known root,
 * so each built-in with UI files is listed here; its folder is the package root, resolved where the runtime runs.
 */
const uiPackages = {
  backlog: '@notrecode/backlog',
  'task-collab': '@notrecode/task-collab',
} as const

/** A package whose entry cannot be resolved (a bundled CLI without it) has no root: `ui.module` then says so. */
const builtinUiRoots = () =>
  Object.fromEntries(
    Object.entries(uiPackages).flatMap(([id, specifier]) => {
      const root = pluginPackageRoot(specifier)
      return root === undefined ? [] : [[id, root] as const]
    }),
  )

export const layoutBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'docklayout',
    description: 'Dockable panel layouts per device and named presets, and the UI contributions (panel kinds, slot items) plugins declare.',
    enabledByDefault: true,
    config: Schema.Struct({}),
    manifest: { tags: ['ui'], area: 'general', name: 'Docklayout', capabilities: { operations: ['docklayout.*', 'ui.*'], permissions: [] } },
    load: async () => [(await import('@notrecode/docklayout/plugin')).layoutPlugin({ uiRoots: builtinUiRoots() })],
  })
