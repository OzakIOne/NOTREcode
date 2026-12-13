import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { threadsArchiveHolds } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/** The Archive holds panel's scenes (`plugins/threads/ui/scenes.ts`) answer `threads.archiveHolds` through its Schema. */
describe('the Archive holds scenes', () => {
  it('declares the entry states plus a phone viewport, each named for the plugin', () => {
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/threads/ui/scenes.ts', scenes }]), [
      'threads-holds-empty',
      'threads-holds-error',
      'threads-holds-loading',
      'threads-holds-phone',
      'threads-holds-populated',
    ])
  })

  it('every answer decodes as threads.archiveHolds output', () => {
    const answers = scenes.scenes.flatMap(scene => scene.fixtures.flatMap(fixture => (fixture.reply.ok ? [fixture.reply.output] : [])))
    const decoded = answers.map(answer => Schema.decodeUnknownSync(threadsArchiveHolds.output)(answer))
    assert.deepStrictEqual(
      decoded.map(answer => answer.holds.length),
      [0, 3, 3],
    )
  })
})
