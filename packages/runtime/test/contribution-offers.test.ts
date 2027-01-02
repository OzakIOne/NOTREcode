import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contributionPoint, makeContributions } from '@notrecode/runtime-contracts/contributions'
import { Effect } from 'effect'
import { distributionBuiltins } from '../src/index.ts'

describe('what packages offer to a contribution point', () => {
  it.effect('reading one point reads its offers once and no other point’s', () =>
    Effect.gen(function* () {
      const blocks = contributionPoint<string>('blocks')
      const targets = contributionPoint<string>('targets')
      const asked: Array<string> = []
      const contributions = makeContributions(async point => {
        asked.push(point)
        return [blocks.offer('a block'), targets.offer('a target')].filter(offer => offer.point === point)
      })
      assert.deepStrictEqual(yield* contributions.offered(blocks), ['a block'])
      assert.deepStrictEqual(yield* contributions.offered(blocks), ['a block'])
      assert.deepStrictEqual(asked, ['blocks'], 'the modules that offer to `targets` stay unread')
      assert.deepStrictEqual(yield* contributions.offered(targets), ['a target'])
      assert.deepStrictEqual(asked, ['blocks', 'targets'])
    }),
  )

  it.effect('every built-in files an offer under the point it is for, or its reader would never see it', () =>
    Effect.gen(function* () {
      const builtins = yield* distributionBuiltins()
      const filed = yield* Effect.forEach(
        builtins.flatMap(entry => Object.entries(entry.offers ?? {}).map(([point, read]) => ({ id: entry.id, point, read }))),
        ({ id, point, read }) => Effect.map(Effect.promise(read), offers => ({ id, point, points: offers.map(offer => offer.point) })),
      )
      assert.includeMembers(
        filed.map(({ id }) => id),
        ['chat-discord', 'chat-slack', 'comments', 'external-hooks'],
      )
      for (const { id, point, points } of filed) assert.deepStrictEqual([...new Set(points)], [point], `${id} offers to ${point}`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
