import { assert, describe, it } from '@effect/vitest'
import { distributionEntriesPlugin } from '../distribution-entries.ts'

describe('the plugins a bundle embeds', () => {
  it('names each package with its entry and every route and peer client its manifest declares, so a release serves what a source run serves', () => {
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
      { id: 'dialer', package: '@fixture/dialer', entryPath: '/repo/dialer/builtin.ts', mounts: [], peerClientPath: '/repo/dialer/peer-client.ts' },
    ])

    assert.isNull(step.load('/repo/packages/runtime/src/distribution-entries.ts'), 'every other module is bundled as written')
    assert.strictEqual(
      step.load('/repo/packages/runtime/src/distribution-bundle.ts'),
      `export const bundledDistribution = [
  { id: "bridge", package: "@fixture/bridge", load: () => import("/repo/bridge/builtin.ts"), mounts: [{ plugin: "bridge", prefix: "/bridge/events/", load: () => import("/repo/bridge/events.ts") }, { plugin: "bridge", prefix: "/bridge/relay", load: () => import("/repo/bridge/relay.ts") }] },
  { id: "quiet", package: "@fixture/quiet", load: () => import("/repo/quiet/builtin.ts"), mounts: [] },
  { id: "dialer", package: "@fixture/dialer", load: () => import("/repo/dialer/builtin.ts"), mounts: [], peerClient: () => import("/repo/dialer/peer-client.ts") },
]
`,
    )
  })
})
