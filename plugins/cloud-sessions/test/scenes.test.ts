import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { SceneIndex } from '@notrecode/ui-scenes/discovery'
import { SceneKernel } from '@notrecode/ui-scenes/kernel'
import { cloudPlaces } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/** Where-runs scenes (`plugins/cloud-sessions/ui/scenes.ts`) answer the reads their real components make. */
const kernelFor = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return Effect.runSync(SceneKernel.make({ scene: id, fixtures: found.fixtures }))
}

describe('the Runs on scenes', () => {
  it('declares the entry states plus the two where-runs scenes', () => {
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/cloud-sessions/ui/scenes.ts', scenes }]), [
      'cloud-sessions-empty',
      'cloud-sessions-error',
      'cloud-sessions-loading',
      'cloud-sessions-populated',
      'cloud-sessions-populated-sheet',
    ])
  })

  it.effect('the populated menu scene answers cloud.places with Codex unavailable and Claude Code ready', () =>
    Effect.gen(function* () {
      const kernel = kernelFor('cloud-sessions-populated')
      const { places } = yield* kernel.client.invoke(cloudPlaces, { path: '/srv/notes' })
      const codex = places.find(place => place.provider === 'codex')
      const claude = places.find(place => place.provider === 'claude')
      assert.strictEqual(codex?.state, 'unavailable')
      assert.strictEqual(claude?.state, 'ready')
      assert.deepStrictEqual(kernel.refusedCalls(), [])
    }),
  )
})
