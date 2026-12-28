import { assert, describe, it } from '@effect/vitest'
import { type TurnRef, turnList, turnName } from '../src/turn-list.ts'

/**
 * The turns a thread panel publishes for its own islands (`apps/web` `thread-panel-part.ts`, read by the composer
 * statistics' jump list): the rail's own list, keyed by panel and thread, so a jump never counts the messages again and
 * two panels on one thread never read each other's turns.
 */

const turn = (over: Partial<TurnRef> = {}): TurnRef => ({
  seq: 1,
  title: 'Fix the login',
  preview: 'Fixing it now',
  kind: 'Answered',
  ...over,
})

describe('turnList', () => {
  it('lists the turns of the panel that asks, when two panels show the same thread', () => {
    turnList.publish({ panel: 'left', thread: 'x', turns: [turn({ seq: 1 })] })
    turnList.publish({ panel: 'right', thread: 'x', turns: [turn({ seq: 1 }), turn({ seq: 2 })] })
    assert.deepStrictEqual(
      turnList.of({ panel: 'right', thread: 'x' }).map(each => each.seq),
      [1, 2],
    )
    assert.deepStrictEqual(
      turnList.of({ panel: 'left', thread: 'x' }).map(each => each.seq),
      [1],
    )
    // A panel that shows another thread, or that never drew, lists none of it.
    assert.deepStrictEqual(turnList.of({ panel: 'left', thread: 'y' }), [])
    assert.deepStrictEqual(turnList.of({ panel: 'never-drawn', thread: 'x' }), [])
    turnList.leave('left', 'x')
    turnList.leave('right', 'x')
  })

  it('drops the turns of a replaced panel while another panel still shows its thread', () => {
    turnList.publish({ panel: 'left', thread: 'x', turns: [turn({ seq: 10 })] })
    turnList.publish({ panel: 'right', thread: 'x', turns: [turn({ seq: 10 })] })
    turnList.publish({ panel: 'left', thread: 'y', turns: [turn({ seq: 11 })] })
    assert.strictEqual(turnList.of({ panel: 'right', thread: 'x' }).length, 1)
    turnList.publish({ panel: 'right', thread: 'z', turns: [] })
    assert.deepStrictEqual(turnList.of({ panel: 'right', thread: 'x' }), [])
    turnList.leave('left', 'x')
    assert.strictEqual(turnList.of({ panel: 'left', thread: 'y' }).length, 1)
    turnList.leave('left', 'y')
    assert.deepStrictEqual(turnList.of({ panel: 'left', thread: 'y' }), [])
    turnList.leave('right', 'z')
  })

  it('keeps one list per panel, so two thread tabs never read each other’s turns', () => {
    turnList.publish({ panel: 'a', thread: 'a', turns: [turn({ seq: 1 })] })
    turnList.publish({ panel: 'b', thread: 'b', turns: [turn({ seq: 2 }), turn({ seq: 3 })] })
    assert.deepStrictEqual(
      turnList.of({ panel: 'a', thread: 'a' }).map(each => each.seq),
      [1],
    )
    assert.deepStrictEqual(
      turnList.of({ panel: 'b', thread: 'b' }).map(each => each.seq),
      [2, 3],
    )
    // A thread no panel drew yet has none: the jump list draws nothing until the rail does.
    assert.deepStrictEqual(turnList.of({ panel: 'a', thread: 'never-shown' }), [])
    turnList.leave('a', 'a')
    turnList.leave('b', 'b')
  })

  it('takes the panel’s next draw in place of the last', () => {
    turnList.publish({ panel: 'c', thread: 'c', turns: [turn({ seq: 1 })] })
    turnList.publish({ panel: 'c', thread: 'c', turns: [turn({ seq: 2, title: 'And then' })] })
    assert.deepStrictEqual(
      turnList.of({ panel: 'c', thread: 'c' }).map(each => each.title),
      ['And then'],
    )
    turnList.leave('c', 'c')
  })
})

describe('turnName', () => {
  it('names a turn by the person’s words', () => {
    assert.strictEqual(turnName(turn()), 'Fix the login')
  })

  it('names a message that carried no words by what answered it, and keeps the rail’s name until an answer comes', () => {
    assert.strictEqual(turnName(turn({ title: 'User message', preview: 'Here is the plan' })), 'Here is the plan')
    assert.strictEqual(turnName(turn({ title: 'User message', preview: '' })), 'User message')
  })
})
