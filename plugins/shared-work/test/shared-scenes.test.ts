import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { sharedList, sharedOpenTasks } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/**
 * The Shared page's scenes (`plugins/shared-work/ui/scenes.ts`) answer `sharedWork.list` with what the service would send,
 * and `sharedWork.openTasks` with the tasks a maintainer picks from.
 */
const answers = {
  'sharedWork.list': Schema.decodeUnknownSync(sharedList.output),
  'sharedWork.openTasks': Schema.decodeUnknownSync(sharedOpenTasks.output),
} as const

describe('the shared-work scenes', () => {
  it('every answer decodes as the operation it stands in for, so the viewer draws rows and not a fixture error', () => {
    const outputs = scenes.scenes.flatMap(scene =>
      scene.fixtures.flatMap(fixture => (fixture.reply.ok ? [{ scene: scene.id, operation: fixture.operation, output: fixture.reply.output }] : [])),
    )
    assert.isAbove(outputs.length, 0)
    for (const each of outputs) {
      // SAFETY: a scene answers one of the operations `answers` describes, and the assertion below names any other.
      const decode = answers[each.operation as keyof typeof answers]
      assert.isDefined(decode, `${each.scene} answers an operation no scene may stand in for: ${each.operation}`)
      decode(each.output)
    }
  })

  /**
   * The maintainer's sections (Choose tasks, Invite a contributor) are drawn from the list answer alone, so a picture of
   * them stands or falls with that answer saying who the installation is: a scene that answers a maintainer without the
   * open tasks would photograph a page whose chooser waits for a read nobody answered, and a contributor's answer must
   * never carry them.
   */
  it('a maintainer’s page answers the tasks it may pick, and a contributor’s page answers none', () => {
    const listAnswers = scenes.scenes.flatMap(scene =>
      scene.fixtures.flatMap(fixture =>
        fixture.reply.ok && fixture.operation === 'sharedWork.list'
          ? [
              {
                scene: scene.id,
                output: answers['sharedWork.list'](fixture.reply.output),
                picks: scene.fixtures.some(other => other.operation === 'sharedWork.openTasks'),
              },
            ]
          : [],
      ),
    )
    const maintainers = listAnswers.filter(answer => answer.output.me.role === 'maintainer')
    const contributors = listAnswers.filter(answer => answer.output.me.role === 'contributor')
    assert.isAbove(maintainers.length, 0, 'a maintainer’s page is one of the pictures')
    assert.isAbove(contributors.length, 0, 'a contributor’s page is one of the pictures')
    for (const answer of maintainers)
      assert.isTrue(
        answer.picks,
        `${answer.scene} draws a maintainer’s page without answering sharedWork.openTasks, so its chooser waits for a read nobody answers`,
      )
    for (const answer of contributors)
      assert.isFalse(answer.picks, `${answer.scene} answers the maintainer’s open tasks on a contributor’s page, which never draws the chooser`)
  })
})
