import { assert, describe, it } from '@effect/vitest'
import { ThreadBands } from '@notrecode/runtime-contracts/thread-bands'
import { subagentsBand, threadSubagentsItem, turnSubagentsItem } from '../src/ui-metadata.ts'

describe('subagents move from the context card to the thread and its turns', () => {
  it('uses the same island for the thread’s row above the composer and for a finished turn’s footer', () => {
    assert.deepStrictEqual([threadSubagentsItem.slot, turnSubagentsItem.slot], ['thread.composer.dock', 'timeline.turn.footer'])
    assert.deepStrictEqual(threadSubagentsItem.source, turnSubagentsItem.source)
    assert.notStrictEqual(threadSubagentsItem.id, turnSubagentsItem.id)
    assert.isTrue(threadSubagentsItem.folds, 'the row folds into the thread’s one line')
  })

  it('says on the thread’s line how many work, else how many only wait, and nothing once all settled', () => {
    const said = (running: number, waiting: number) => {
      const view = ThreadBands.view(subagentsBand, { rows: [], count: 3, running, waiting })
      return view === null ? null : [view.state, view.text]
    }
    assert.deepStrictEqual(said(2, 1), ['live', '2 subagents running'])
    assert.deepStrictEqual(said(1, 0), ['live', '1 subagent running'])
    assert.deepStrictEqual(said(0, 1), ['live', '1 subagent waiting'])
    assert.isNull(said(0, 0))
  })

  it('stands in the jump row as one static button only while subagents run: singular or plural, never when only waiting', () => {
    const edge = (running: number, waiting: number) => ThreadBands.view(subagentsBand, { rows: [], count: 3, running, waiting })?.edge
    assert.deepStrictEqual(edge(1, 2), { icon: 'users', text: '1 subagent', strip: 'subagents' })
    assert.deepStrictEqual(edge(3, 2), { icon: 'users', text: '3 subagents', strip: 'subagents' })
    assert.isUndefined(edge(0, 2))
    assert.isUndefined(edge(0, 0))
  })
})
