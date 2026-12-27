import { assert, describe, it } from '@effect/vitest'
import scenes from '../ui/scenes.ts'

/** The browser-use scenes (`plugins/browser-use/ui/scenes.ts`): the scene viewer and the screenshot runs read them by path. */
describe('the browser-use scenes', () => {
  it('declares its scenes under the plugin, each id named for it and none twice', () => {
    const ids = scenes.scenes.map(scene => scene.id)
    assert.isAbove(ids.length, 0)
    assert.strictEqual(new Set(ids).size, ids.length)
    for (const id of ids) assert.isTrue(id.startsWith('browser-use-'), `${id} is named for the plugin`)
  })
})
