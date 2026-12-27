import { FabricConfig } from './config.ts'

/** The `fabric` built-in entry, as data. Off by default: its tools would sit in every agent's tool list. */
export const fabricBuiltin = {
  id: 'fabric',
  description:
    'Look at an app that speaks the Fabric protocol, list its files, and copy its source and shared data into a new folder. It only reads, and nothing it downloads is run.',
  enabledByDefault: false,
  config: FabricConfig,
  manifest: {
    tags: ['integrations', 'experimental'] as const,
    area: 'general' as const,
    name: 'Fabric apps',
    requires: { plugins: ['web-tools', 'tools'] },
    capabilities: { operations: ['fabric.*'], permissions: ['net', 'fs'] as const, access: { net: true } },
  },
  // Imported lazily: a boot never evaluates the plugin until the entry is enabled.
  load: async (config: FabricConfig) => {
    const { fabricPlugin } = await import('./plugin.ts')
    return [fabricPlugin({ config })]
  },
}
