import { assert, describe, it } from '@effect/vitest'
import { distributionEntriesPlugin } from '../distribution-entries.ts'

describe('the plugins a bundle embeds', () => {
  it('names each package with its entry and every route its manifest declares, so a release serves what a source run serves', () => {
    const step = distributionEntriesPlugin([
      {
        id: 'bridge',
        package: '@fixture/bridge',
        entryPath: '/repo/bridge/builtin.ts',
        mounts: [
          { prefix: '/bridge/events/', path: '/repo/bridge/events.ts' },
          { prefix: '/bridge/relay', path: '/repo/bridge/relay.ts' },
        ],
      },
      { id: 'quiet', package: '@fixture/quiet', entryPath: '/repo/quiet/builtin.ts', mounts: [] },
    ])

    assert.isNull(step.load('/repo/packages/runtime/src/distribution-entries.ts'), 'every other module is bundled as written')
    assert.strictEqual(
      step.load('/repo/packages/runtime/src/distribution-bundle.ts'),
      `export const bundledDistribution = [
  { package: "@fixture/bridge", load: () => import("/repo/bridge/builtin.ts"), mounts: [{ plugin: "bridge", prefix: "/bridge/events/", load: () => import("/repo/bridge/events.ts") }, { plugin: "bridge", prefix: "/bridge/relay", load: () => import("/repo/bridge/relay.ts") }] },
  { package: "@fixture/quiet", load: () => import("/repo/quiet/builtin.ts"), mounts: [] },
]
`,
    )
  })
})
