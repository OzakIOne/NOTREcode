import { assert, describe, it } from '@effect/vitest'
import { projectsList } from '@notrecode/threads/projects'
import { SceneIndex } from '@notrecode/ui-scenes/discovery'
import { SceneKernel } from '@notrecode/ui-scenes/kernel'
import { Effect } from 'effect'
import { projectsSummary } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/** The Projects panel's scenes (`plugins/projects/ui/scenes.ts`) answer its reads through their Schemas. */
describe('the Projects scenes', () => {
  it('declares the entry states and a phone viewport', () => {
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/projects/ui/scenes.ts', scenes }]), [
      'projects-empty',
      'projects-error',
      'projects-loading',
      'projects-phone',
      'projects-populated',
    ])
  })

  it.effect('the populated scene answers the four parts a row reads, for every project it lists', () =>
    Effect.gen(function* () {
      const populated = scenes.scenes.find(each => each.id === 'projects-populated')
      assert.isDefined(populated)
      const kernel = yield* SceneKernel.make({ scene: populated.id, fixtures: populated.fixtures })
      const { projects } = yield* kernel.client.invoke(projectsList, {})
      const paths = projects.map(each => each.path)
      for (const part of ['threads', 'reviews', 'pullRequests', 'history'] as const) {
        const summary = yield* kernel.client.invoke(projectsSummary, { part, projects: paths })
        assert.strictEqual(summary.part, part)
        assert.deepStrictEqual(
          summary.rows.map(row => row.project),
          paths,
        )
      }
      assert.deepStrictEqual(kernel.refusedCalls(), [])
    }),
  )
})
