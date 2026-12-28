// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { DragBand } from '../src/ui/drag-select.ts'

/** A row as the list draws it: a `li` that names its thread, holding the whole-row control other controls sit above. */
const row = (id: string, ...children: ReadonlyArray<string>) => {
  const li = document.createElement('li')
  li.setAttribute('data-thread', id)
  li.innerHTML = children.join('')
  document.body.append(li)
  return li
}

describe('the band a drag draws over the thread list', () => {
  it('starts on a row and never on a control, a field or a drag handle', () => {
    const li = row(
      'a',
      '<button data-row-select=""><span id="title">a title</span></button>' +
        '<button id="actions"><span id="dot">⋯</span></button>' +
        '<label id="pick"><input id="box" type="checkbox"></label>' +
        '<span id="handle" data-drag-handle></span>',
    )
    const at = (id: string) => li.querySelector(`#${id}`)
    // The row's own control is the drag handle a press already uses: in selection mode it is where the band begins.
    assert.isTrue(DragBand.startsOn(at('title')))
    assert.isTrue(DragBand.startsOn(at('title')?.parentElement ?? null), 'the whole-row control itself')
    assert.isFalse(DragBand.startsOn(at('dot')), 'a row tool above it keeps its press')
    assert.isFalse(DragBand.startsOn(at('pick')), 'the checkbox label keeps its press')
    assert.isFalse(DragBand.startsOn(at('box')), 'the field inside it too')
    assert.isFalse(DragBand.startsOn(at('handle')), 'a drag handle keeps its drag')
    assert.isFalse(DragBand.startsOn(document.body), 'and nothing outside a row starts one')
    assert.isFalse(DragBand.startsOn(null))
    li.remove()
  })

  it('names the thread of the row a press landed in', () => {
    const li = row('thread-a', '<span id="deep">title</span>')
    assert.strictEqual(DragBand.rowOf(li.querySelector('#deep')), 'thread-a')
    assert.strictEqual(DragBand.rowOf(li), 'thread-a')
    assert.isUndefined(DragBand.rowOf(document.body))
    assert.isUndefined(DragBand.rowOf(null))
    li.remove()
  })

  it('reads the rows a person can pick off the drawn list, in its own order, and nothing it does not show', () => {
    document.body.innerHTML = `
      <ul id="threads">
        <li data-thread="a"><div><label data-pick="a"><input type="checkbox"></label></div></li>
        <li data-thread="b"><div><label data-pick="b"><input type="checkbox"></label></div>
          <ul><li data-thread="sub" data-child-of="b"><div><label data-pick="sub"><input type="checkbox"></label></div></li></ul>
        </li>
        <li data-thread="c"><div><button data-row-select="">no pick label: the archived view draws none</button></div></li>
        <li data-thread="d"><div><label data-pick="d"><input type="checkbox"></label></div></li>
      </ul>`
    // The order is the document's, the subagent's row nested in its parent is not a row of the list, and a row with no pick
    // label (the archived view) is not one either.
    assert.deepStrictEqual(DragBand.drawn(), ['a', 'b', 'd'])
    // A row hidden by a fold, a filter or a search simply is not in the document: no band can reach it.
    document.querySelector('[data-thread="b"]')?.remove()
    assert.deepStrictEqual(DragBand.drawn(), ['a', 'd'])
    assert.deepStrictEqual(DragBand.between(DragBand.drawn(), 'a', 'd'), ['a', 'd'], 'the folded row is in no band')
    document.body.innerHTML = ''
  })

  it('takes the rows between the one it began on and the one it reached, either way round, inclusive', () => {
    const order = ['a', 'b', 'c', 'd', 'e']
    assert.deepStrictEqual(DragBand.between(order, 'b', 'd'), ['b', 'c', 'd'])
    assert.deepStrictEqual(DragBand.between(order, 'd', 'b'), ['b', 'c', 'd'], 'a drag upward is the same range')
    assert.deepStrictEqual(DragBand.between(order, 'c', 'c'), ['c'], 'the row it began on is in it')
    assert.deepStrictEqual(DragBand.between(order, 'a', 'e'), order)
    assert.deepStrictEqual(DragBand.between(order, 'a', 'gone'), [], 'a row the list no longer draws widens nothing')
    assert.deepStrictEqual(DragBand.between([], 'a', 'b'), [])
  })

  it('replaces the selection without a modifier and adds to it with Shift or Cmd, never past the cap', () => {
    assert.deepStrictEqual(DragBand.selection({ base: ['x', 'y'], band: ['a', 'b'], add: false, cap: 50 }), ['a', 'b'])
    assert.deepStrictEqual(DragBand.selection({ base: ['x', 'y'], band: ['a', 'b'], add: true, cap: 50 }), ['x', 'y', 'a', 'b'])
    assert.deepStrictEqual(DragBand.selection({ base: ['a'], band: ['a', 'b'], add: true, cap: 50 }), ['a', 'b'], 'no row twice')
    assert.deepStrictEqual(DragBand.selection({ base: ['x'], band: ['a', 'b', 'c'], add: true, cap: 3 }), ['x', 'a', 'b'])
    assert.deepStrictEqual(DragBand.selection({ base: [], band: [], add: false, cap: 50 }), [])
  })

  it('holds a press under a hand as a click, and never as a band', () => {
    assert.isAtMost(DragBand.slop, 8, 'a few pixels, as Finder takes it')
    assert.isAtLeast(DragBand.slop, 4)
  })

  it('folds for 200 ms, and not at all when the person asked for less motion', () => {
    assert.strictEqual(DragBand.foldMillis(false), 200)
    assert.strictEqual(DragBand.foldMillis(true), 0)
  })

  it('says the count once, and names the one row a batch could not archive', () => {
    assert.strictEqual(DragBand.notice({ count: 1, refusal: null }), '1 thread archived')
    assert.strictEqual(DragBand.notice({ count: 3, refusal: null }), '3 threads archived')
    assert.strictEqual(
      DragBand.notice({ count: 2, refusal: { title: 'c', reason: 'ThreadNotFound: no thread c' } }),
      '2 threads archived, but “c” could not be: ThreadNotFound: no thread c',
    )
    assert.strictEqual(
      DragBand.notice({ count: 0, refusal: { title: 'a', reason: 'ThreadNotFound: no thread a' } }),
      'Could not archive “a”: ThreadNotFound: no thread a',
    )
  })
})
