import { assert, describe, it } from '@effect/vitest'
import { kitEntries } from '../src/kit-entries.ts'

/**
 * The UI kit lists every shared component a view can draw with an example a person can look at and copy (plans/17 row
 * Q11). An entry with no example is a row in the kit panel that shows nothing, and a duplicate id makes the viewer's
 * filter and its anchors ambiguous, so both fail here.
 */
describe('every kit entry has an example', () => {
  it('lists at least one entry', () => {
    assert.isAbove(kitEntries.length, 0)
  })

  it.each(kitEntries)('$id carries a title, a group, a source and a usage', entry => {
    assert.isNotEmpty(entry.title)
    assert.isNotEmpty(entry.group)
    assert.isNotEmpty(entry.source)
    assert.isNotEmpty(entry.usage)
  })

  it.each(kitEntries)('$id has examples, each with a unique id, a label and a snippet', entry => {
    assert.isAbove(entry.examples.length, 0)
    const ids = entry.examples.map(example => example.id)
    assert.deepStrictEqual(new Set(ids).size, ids.length, `duplicate example id in ${entry.id}: ${ids.join(', ')}`)
    for (const example of entry.examples) {
      assert.isNotEmpty(example.label)
      assert.isNotEmpty(example.code)
      assert.isAbove(example.states.length, 0)
      assert.isFunction(example.render)
    }
  })

  it('gives every entry an id no other entry takes', () => {
    const ids = kitEntries.map(entry => entry.id)
    assert.deepStrictEqual(new Set(ids).size, ids.length, `duplicate entry id: ${ids.join(', ')}`)
  })
})
