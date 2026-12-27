import { assert, describe, it } from '@effect/vitest'
import { uiContextCards } from '@notrecode/runtime-contracts/context-cards'
import { SceneKernel } from '@notrecode/ui-scenes/kernel'
import { Effect } from 'effect'
import scenes from '../ui/scenes.ts'

/** The Background commands card's scenes (`plugins/delegation/ui/scenes.ts`) answer `ui.contextCards` through its own Schema. */
describe('the Background commands card scenes', () => {
  it.effect('the populated scene is one card that says how many run, with a Stop on the running command alone', () =>
    Effect.gen(function* () {
      const found = scenes.scenes.find(each => each.id === 'delegation-background-commands')
      assert.isDefined(found)
      const kernel = yield* SceneKernel.make({ scene: found.id, fixtures: found.fixtures })
      const cards = yield* kernel.client.invoke(uiContextCards, { threadId: 't1' })
      assert.deepStrictEqual(
        cards.map(card => [card.id, card.summary]),
        [['delegation.background-jobs', '1 of 3 running']],
      )
      assert.deepStrictEqual(
        cards.flatMap(card => card.rows).map(row => [row.label, (row.actions ?? []).map(action => action.title)]),
        [
          ['Start the web app', ['Stop']],
          ['Watch the unit tests', []],
          ['Build the docs', []],
        ],
      )
      assert.deepStrictEqual(kernel.refusedCalls(), [])
    }),
  )
})
