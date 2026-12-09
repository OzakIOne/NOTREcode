import { SwarmOptions } from './contracts.ts'

/**
 * The `swarm` built-in entry, as data (the runtime builds the registry entry from it, `builtin-entries.gen.ts`).
 * Off by default: a swarm spends one model turn per task and a workspace each, so it loads only when an installation
 * asks for it (`plugins.builtin.swarm.enabled: true`). S1 ships `swarm.plan` only, which spends nothing.
 */
export const swarmBuiltin = {
  id: 'swarm',
  description: 'Plan a DAG of cheap tasks over one shared prompt prefix, each owning exact files on its own workspace, before any of it starts.',
  enabledByDefault: false,
  config: SwarmOptions,
  manifest: {
    tags: ['agents', 'vcs'] as const,
    area: 'models' as const,
    name: 'Swarm',
    requires: { plugins: ['threads', 'runs', 'workspace', 'backlog', 'workstream'] },
    capabilities: { operations: ['swarm.*'] },
  },
  // Imported lazily: a boot never evaluates the plugin until the entry is enabled.
  load: async (config: SwarmOptions) => {
    const { swarmPlugin } = await import('./plugin.ts')
    return [swarmPlugin(config)]
  },
}
