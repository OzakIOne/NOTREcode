import { assert, describe, it } from '@effect/vitest'
import type { Message, MessagePart } from '@notrecode/threads/contracts'
import { step } from '../src/app/loop.ts'
import { type Model, type Msg, TuiModel } from '../src/app/model.ts'

/**
 * Opening a thread reads its newest page (`messages.watch` with `tail`), so the history behind it is not in the
 * snapshot: the transcript scrolls back a page at a time through the snapshot's `earlier` cursor, and stops asking once
 * the thread's first message is loaded. A resume after a generation change carries no `earlier`, which says nothing
 * about the pages already read.
 */

const human = { id: 'local', kind: 'human' as const, installation: null }

const message = (seq: number, text: string): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text } satisfies MessagePart],
  author: human,
  onBehalfOf: null,
  correlationId: 'c',
  at: seq,
})

const model = (change: Partial<Model> = {}): Model => ({
  ...TuiModel.initial({ width: 100, height: 30, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  selected: 't1',
  messages: [],
  ...change,
})

const keys = (id: string) => ({ _tag: 'Input', event: { _tag: 'Key', key: { id, text: '' } } }) as const

/** A bounded snapshot: the newest page, plus the seq to page backwards from. */
const page = (messages: ReadonlyArray<Message>, earlier: number | null): Msg => ({
  _tag: 'Messages',
  thread: 't1',
  event: { _tag: 'Snapshot', thread: 't1', messages, cursor: messages.at(-1)?.seq ?? 0, earlier },
})

const olderPage = (messages: ReadonlyArray<Message>, earlier: number | null): Msg => ({
  _tag: 'MessagesOlder',
  thread: 't1',
  messages,
  earlier,
})

describe('a thread opened on its newest page', () => {
  it('asks for the page before the loaded ones once, at the cursor the snapshot carries', () => {
    const opened = step(model(), page([message(9, 'nine')], 8), [])
    assert.strictEqual(opened.model.earlier, 8, 'the snapshot says where the pages before it start')

    const back = step(opened.model, keys('pageup'), [])
    assert.deepStrictEqual(
      back.commands.map(command => command._tag === 'LoadOlder' && { thread: command.thread, cursor: command.cursor }),
      [{ thread: 't1', cursor: 8 }],
      'scrolling back to the first loaded row reads one page below it',
    )
    assert.isTrue(back.model.earlierLoading, 'and marks the read in flight')

    const again = step(back.model, keys('pageup'), [])
    assert.deepStrictEqual(again.commands, [], 'a second scroll while it is in flight asks nothing more')
  })

  it('merges the page it reads and stops asking at the thread’s first message', () => {
    const back = step(step(model(), page([message(9, 'nine')], 8), []).model, keys('pageup'), [])
    const read = step(back.model, olderPage([message(7, 'seven'), message(8, 'eight')], 6), [])
    assert.deepStrictEqual(
      read.model.messages.map(each => each.seq),
      [7, 8, 9],
      'the page joins in seq order',
    )
    assert.strictEqual(read.model.earlier, 6, 'the page’s own cursor is where the next one starts')
    assert.isFalse(read.model.earlierLoading)

    const last = step(step(read.model, keys('pageup'), []).model, olderPage([message(1, 'one')], null), [])
    assert.deepStrictEqual(
      last.model.messages.map(each => each.seq),
      [1, 7, 8, 9],
    )
    assert.strictEqual(last.model.earlier, null, 'the first message is loaded, so nothing is left behind it')
    assert.deepStrictEqual(step(last.model, keys('pageup'), []).commands, [], 'and a further scroll asks nothing')
  })

  it('keeps the pages it can still read across a resume snapshot that carries no earlier cursor', () => {
    const resumed = step(
      model({ messages: [message(9, 'nine')], earlier: 8 }),
      // An unbounded snapshot: a resume after a generation change asks for `{ thread }` alone, so it carries no `earlier`.
      { _tag: 'Messages', thread: 't1', event: { _tag: 'Snapshot', thread: 't1', messages: [message(10, 'ten')], cursor: 10 } },
      [],
    )
    assert.strictEqual(resumed.model.earlier, 8, 'an unbounded resume says nothing about the pages already read')

    const bounded = step(resumed.model, page([], null), [])
    assert.strictEqual(bounded.model.earlier, null, 'a bounded snapshot that is the whole thread clears it')
  })

  it('draws no hole after a drop that outlasted one page: the page stands alone and pages back from its start', () => {
    const held = model({ messages: [message(1, 'one'), message(2, 'two')], earlier: null })
    const apart = step(held, page([message(8, 'eight'), message(9, 'nine')], 8), [])
    assert.deepStrictEqual([apart.model.messages.map(each => each.seq), apart.model.earlier], [[8, 9], 8])

    const touching = step(held, page([message(3, 'three'), message(4, 'four')], 3), [])
    assert.deepStrictEqual(
      touching.model.messages.map(each => each.seq),
      [1, 2, 3, 4],
      'a page that starts right after what is held joins it',
    )
  })

  it('ignores a page that answers for another thread', () => {
    const state = model({ messages: [message(9, 'nine')], earlier: 8 })
    const stray = step(state, { _tag: 'MessagesOlder', thread: 't2', messages: [message(1, 'one')], earlier: null }, [])
    assert.deepStrictEqual(
      stray.model.messages.map(each => each.seq),
      [9],
    )
    assert.strictEqual(stray.model.earlier, 8)
  })
})
