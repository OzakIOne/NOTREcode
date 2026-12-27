import { assert, describe, it } from '@effect/vitest'
import { projectDragData, projectDragSource, projectDragType, projectDropTarget, projectTargetAttribute, readProjectDrop } from '../src/project-drag.ts'

describe('the project drag contract (C2)', () => {
  it('round-trips the project paths under the one drag type', () => {
    const data = projectDragData({ paths: ['/a', '/b'] })
    assert.deepStrictEqual(Object.keys(data), [projectDragType])
    assert.deepStrictEqual(readProjectDrop({ data }), { paths: ['/a', '/b'] })
  })

  it('reads no drop when the data is absent, malformed or names no paths', () => {
    assert.isUndefined(readProjectDrop({ data: {} }))
    assert.isUndefined(readProjectDrop({ data: { [projectDragType]: 'not json' } }))
    assert.isUndefined(readProjectDrop({ data: { [projectDragType]: JSON.stringify({ paths: [] }) } }))
  })

  it('declares the source copy-move and each target effect, with a readable target attribute', () => {
    assert.deepStrictEqual(projectDragSource, { effectAllowed: 'copyMove' })
    assert.deepStrictEqual(projectDropTarget(), { accepts: [projectDragType], dropEffect: 'copy' })
    assert.deepStrictEqual(projectDropTarget('move'), { accepts: [projectDragType], dropEffect: 'move' })
    assert.strictEqual(projectTargetAttribute, 'data-project-target')
  })
})
