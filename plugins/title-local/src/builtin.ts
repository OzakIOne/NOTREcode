import { TitleLocalConfig } from './config.ts'

/**
 * The `title-local` built-in entry, as data (see `@notrecode/drop/builtin`). Off by default: it needs a model folder and
 * onnxruntime-node, which notrecode does not install; `notre plugins enable title-local` turns it on once both are there.
 */
export const titleLocalBuiltin = {
  id: 'title-local',
  description: 'Local titles: a small model on this machine names threads, with no account and no cost per title.',
  enabledByDefault: false,
  config: TitleLocalConfig,
  manifest: {
    tags: ['agents'] as const,
    area: 'models' as const,
    name: 'Local titles',
    requires: { plugins: ['threads', 'thread-titles'] },
    capabilities: { operations: ['threads.suggestTitle'] },
  },
  // Imported lazily: a boot never evaluates the plugin until the entry is enabled.
  load: async (config: TitleLocalConfig) => {
    const { titleLocalPlugin } = await import('./plugin.ts')
    return [titleLocalPlugin(config)]
  },
}
