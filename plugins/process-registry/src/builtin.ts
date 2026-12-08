import { definePlugin, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, Schema } from 'effect'

const ProcessRegistryConfig = Schema.Struct({
  staleAfterMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_080 }))).annotate({
    description: 'A maocode process with no heartbeat for this many minutes is a leftover. Default 10.',
  }),
  idleAfterMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_080 }))).annotate({
    description: 'A keeper or daemon with no client and no work for this many minutes is a leftover. Default 30.',
  }),
  goneRetentionDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 365 }))).annotate({
    description: 'Days an ended process stays listed by `mao ps --all`. Default 7.',
  }),
})
type ProcessRegistryConfig = typeof ProcessRegistryConfig.Type

/**
 * The `process-registry` built-in entry, as data. On by default: setup starts nothing, and the registry directory is
 * read only when `mao ps`, the Leftovers panel or the Host panel asks.
 */
export const processRegistryBuiltin = {
  id: 'process-registry',
  description:
    'Every maocode process on this host, whatever home it runs against (servers, daemons, keepers, fleet workers, test servers): who owns it, its parent, build and heartbeat, whether it still runs, and which ones are leftovers. Stops them by id, after a preview.',
  enabledByDefault: true,
  config: ProcessRegistryConfig,
  manifest: {
    tags: ['observability'] as const,
    area: 'general' as const,
    name: 'Process registry',
    capabilities: { operations: ['processRegistry.list', 'processRegistry.stop', 'processRegistry.reap'] },
    permissions: ['process', 'fs'] as const,
  },
  load: async (config: ProcessRegistryConfig) => {
    const [{ processRegistryPlugin }, exposures] = await Promise.all([import('./plugin.ts'), import('./exposures.ts')])
    const plugin = processRegistryPlugin(config)
    const exposure = whenLoaded(exposeTools({ name: 'process-registry', entries: exposures.processRegistryExposureEntries }))
    return [
      definePlugin({
        id: plugin.id,
        version: plugin.version,
        operations: plugin.operations ?? [],
        setup: Effect.map(plugin.setup, contributions => [...contributions, exposure]),
      }),
    ]
  },
}
