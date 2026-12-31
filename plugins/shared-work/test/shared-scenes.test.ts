import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { sharedList } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/** The Shared page's scenes (`plugins/shared-work/ui/scenes.ts`) answer `sharedWork.list` with what the service would send. */
describe('the shared-work scenes', () => {
  it('every list answer decodes as sharedWork.list, so the viewer draws rows and not a fixture error', () => {
    const decode = Schema.decodeUnknownSync(sharedList.output)
    const outputs = scenes.scenes.flatMap(scene =>
      scene.fixtures.flatMap(fixture => (fixture.reply.ok ? [{ scene: scene.id, operation: fixture.operation, output: fixture.reply.output }] : [])),
    )
    assert.isAbove(outputs.length, 0)
    for (const each of outputs) {
      assert.strictEqual(each.operation, 'sharedWork.list', each.scene)
      decode(each.output)
    }
  })
})
