import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { distributionBuiltins, fromDistribution } from '../src/builtins.ts'
import { distributionProfile } from '../src/config.ts'
import { requiredPlugins } from '../src/manifest.ts'

/** The built-in ids the distribution's default profile names: the set a release boots by default. */
const standardIds = Object.keys(distributionProfile.document.config?.plugins?.builtin ?? {})

describe('built-in entries from the distribution', () => {
  // All three cases read the same distribution. Filtering builds a separate list.
  const distribution = Effect.runSync(Effect.cached(distributionBuiltins()))

  it.effect('every id the default profile names resolves to an entry, the plugin packages’ found through the plugin index', () =>
    Effect.gen(function* () {
      const entries = yield* distribution
      const ids = entries.map(entry => entry.id)
      assert.deepStrictEqual(
        standardIds.filter(id => !ids.includes(id)),
        [],
        'an id no runtime entry and no plugin package declares is a broken distribution',
      )
      // A package may carry several entries, each under its own id, and its id need not be its package name.
      assert.includeMembers(ids, ['processes', 'processes-supervisor', 'tools', 'replay', 'drop', 'webmcp'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('each entry comes after the entries it requires', () =>
    Effect.gen(function* () {
      const entries = yield* distribution
      const position = new Map(entries.map((entry, index) => [entry.id, index]))
      const late = entries.flatMap(entry =>
        requiredPlugins(entry.manifest ?? {}).flatMap(required => {
          const at = position.get(required.id)
          return at !== undefined && at > (position.get(entry.id) ?? 0) ? [`${entry.id} before ${required.id}`] : []
        }),
      )
      assert.deepStrictEqual(late, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('a distribution that leaves drop and webmcp out boots without those entries, and skips an id nothing declares', () =>
    Effect.gen(function* () {
      const declared = yield* distribution
      const without = standardIds.filter(id => id !== 'drop' && id !== 'webmcp')
      assert.isBelow(without.length, standardIds.length, 'the shipped default profile names both entries this proves are optional')
      const ids = fromDistribution({ declared, ids: [...without, 'not-a-plugin'] }).map(entry => entry.id)
      assert.notInclude(ids, 'drop')
      assert.notInclude(ids, 'webmcp')
      assert.notInclude(ids, 'not-a-plugin')
      assert.strictEqual(ids.length, without.length)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
