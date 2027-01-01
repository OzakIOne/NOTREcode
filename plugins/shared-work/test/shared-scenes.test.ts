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
})
