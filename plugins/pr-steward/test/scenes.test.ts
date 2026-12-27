import { assert, describe, it } from '@effect/vitest'
import { SceneIndex } from '@notrecode/ui-scenes/discovery'
import { SceneKernel } from '@notrecode/ui-scenes/kernel'
import { Effect } from 'effect'
import { prStewardList, prStewardStatus } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/** The PR steward section's scenes (`plugins/pr-steward/ui/scenes.ts`) answer its reads through their Schemas. */
describe('the PR steward scenes', () => {
  it('declares the entry states and a phone viewport', () => {
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/pr-steward/ui/scenes.ts', scenes }]), [
      'pr-steward-empty',
      'pr-steward-error',
      'pr-steward-loading',
      'pr-steward-phone',
      'pr-steward-populated',
    ])
  })

  it.effect('the populated scene answers the status of the steward it lists', () =>
    Effect.gen(function* () {
      const populated = scenes.scenes.find(each => each.id === 'pr-steward-populated')
      assert.isDefined(populated)
      const kernel = yield* SceneKernel.make({ scene: populated.id, fixtures: populated.fixtures })
      const [listed] = yield* kernel.client.invoke(prStewardList, {})
      assert.isDefined(listed)
      const status = yield* kernel.client.invoke(prStewardStatus, { id: listed.id })
      assert.deepStrictEqual(status, listed)
      assert.deepStrictEqual(kernel.refusedCalls(), [])
    }),
  )
})
