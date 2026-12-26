import { Schema } from 'effect'

/**
 * The `zen` built-in entry, as data: the distraction-free mobile web UI at `/?zen=1`. The page, its launchers and its
 * islands load lazily through the plugin, so a boot that never asks for Zen evaluates none of them.
 */
export const zenBuiltin = {
  id: 'zen',
  description: 'Distraction-free Zen mobile web UI at /?zen=1.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  manifest: {
    tags: ['ui', 'remote'] as const,
    area: 'general' as const,
    name: 'Zen mobile UI',
    hosts: ['web'] as const,
    capabilities: {},
  },
  load: () => import('./plugin.ts').then(m => [m.zenPlugin()]),
}
