import { SpacesOptions } from './settings.ts'

/**
 * Spaces (`spaces.*`): a titled tree of Markdown pages scoped to a thread, a project or the team, which people and agents
 * edit at the same time. Off by default (spaces plan §2.8, lead decision 2026-11-26): it adds fifteen operations to every
 * agent. The tree lives in Spaces. Body and media operations check their providers before writing.
 */
export const spacesBuiltin = {
  id: 'spaces',
  description:
    'Spaces: a titled tree of Markdown pages shared by a thread, a project or the team; people and agents edit a page at the same time, with a history and a rewind.',
  enabledByDefault: false,
  config: SpacesOptions,
  manifest: {
    tags: ['collaboration'] as const,
    area: 'general' as const,
    name: 'Spaces',
    capabilities: { operations: ['spaces.*'] },
  },
  // Imported lazily: enabling spaces never evaluates Yjs at boot.
  load: async (config: SpacesOptions) => {
    const { makeSpacesPlugin } = await import('./plugin.ts')
    return [makeSpacesPlugin(config)]
  },
}
