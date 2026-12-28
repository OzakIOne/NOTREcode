import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import type { Message as ThreadMessage, MessagesEvent } from '@notrecode/threads/contracts'
import { timelinePage } from '@notrecode/threads/timeline'
import { openThread, Recording, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { windowLimit } from '../src/ui/message-window.ts'
import { scrollMotion } from '../src/ui/scroll-motion.ts'

/**
 * The hold/land rule: while the scroll moves (`scroll-motion.ts`), a page the reader nears is read ahead but the rows
 * drawn do not change and nothing is trimmed; at rest everything due lands in one step.
 */

const message = (seq: number): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text: `#${seq}` }],
  author: { id: 'alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})

const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => message(from + index))
const seqs = (model: ThreadViewModel) => model.messages.map(item => item.seq)
const names = (step: { readonly commands: ReadonlyArray<{ readonly name: string }> }) => step.commands.map(command => command.name)
const reads = (step: { readonly commands: ReadonlyArray<{ readonly name: string }> }) =>
  names(step).filter(name => ['LoadEarlier', 'LoadLater', 'LoadTail', 'LoadAround'].includes(name))
const drawn = (model: ThreadViewModel) => ThreadViewPart.rows(model).filter(row => row._tag !== 'Divider' && row._tag !== 'Since').length

const send = (model: ThreadViewModel, message: ThreadViewMessage) => ThreadViewPart.update(model, message)

const received = (event: MessagesEvent) => Schema.decodeUnknownSync(ThreadViewMessage)({ _tag: 'ReceivedMessages', event })

const opened = (messages: ReadonlyArray<ThreadMessage> = range(321, 400)): ThreadViewModel => {
  const base = openThread(ThreadViewPart.init().model, 't1', 'T1', undefined)
  return send(
    base,
    received({
      _tag: 'Snapshot',
      thread: 't1',
      messages: [...messages],
      cursor: messages.at(-1)?.seq ?? 0,
      ...(messages[0] !== undefined && messages[0].seq > 1 ? { earlier: messages[0].seq } : {}),
    }),
  ).model
}

const rests = () => scrollMotion.rest()

describe('the scroll hold', () => {
  it('reads the older page ahead, draws nothing until the scroll rests, then joins it in one step', () => {
    const model = opened()
    assert.strictEqual(drawn(model), timelinePage)
    scrollMotion.hold()
    const asked = send(model, ThreadViewMessage.ShowedEarlier())
    assert.deepStrictEqual(reads(asked), ['LoadEarlier'])
    assert.include(names(asked), 'WatchPage')
    assert.strictEqual(asked.model.shown, timelinePage, 'no row is drawn while the scroll moves')
    assert.isTrue(asked.model.due.earlier)

    const answer = ThreadViewMessage.ReceivedEarlier({ threadId: 't1', opened: model.opened, cursor: 321, messages: range(241, 320), next: 241 })
    const held = send(asked.model, answer)
    assert.strictEqual(held.model.messages.length, timelinePage, 'the answer joins nothing while the scroll moves')
    assert.deepStrictEqual(
      held.model.kept.earlier?.messages.map(item => item.seq),
      range(241, 320).map(item => item.seq),
    )
    assert.isNull(held.model.asking.earlier, 'the page arrived, so its watch asks no more')
    assert.deepStrictEqual(reads(send(held.model, ThreadViewMessage.ShowedEarlier())), [], 'a page already kept is not asked for twice')

    rests()
    const landed = send(held.model, ThreadViewMessage.ScrollRested())
    assert.deepStrictEqual(
      seqs(landed.model),
      range(241, 400).map(item => item.seq),
      'the kept page joins in one step',
    )
    assert.strictEqual(landed.model.shown, drawn(landed.model), 'all loaded rows are drawn at once')
    assert.isNull(landed.model.kept.earlier)
    assert.strictEqual(landed.model.earlier, 241)
    assert.isFalse(landed.model.due.earlier)
  })

  it('lands an earlier page asked at rest and answered while the scroll moves when the scroll rests', () => {
    const model = opened()
    const asked = send(model, ThreadViewMessage.ShowedEarlier())
    assert.deepStrictEqual(reads(asked), ['LoadEarlier'])
    scrollMotion.hold()
    const answer = ThreadViewMessage.ReceivedEarlier({ threadId: 't1', opened: model.opened, cursor: 321, messages: range(241, 320), next: 241 })
    const held = send(asked.model, answer)
    assert.strictEqual(held.model.messages.length, timelinePage, 'the answer joins nothing while the scroll moves')
    assert.deepStrictEqual(
      held.model.kept.earlier?.messages.map(item => item.seq),
      range(241, 320).map(item => item.seq),
    )
    assert.isTrue(held.model.due.earlier)

    rests()
    const landed = send(held.model, ThreadViewMessage.ScrollRested())
    assert.deepStrictEqual(
      seqs(landed.model),
      range(241, 400).map(item => item.seq),
      'the kept page joins when the scroll rests',
    )
    assert.isNull(landed.model.kept.earlier)
    assert.strictEqual(landed.model.earlier, 241)
  })

  it('widens the loaded rows only at rest, in one step', () => {
    const model = { ...opened(range(1, 80)), shown: 40 }
    assert.strictEqual(drawn(model), 80)
    scrollMotion.hold()
    const asked = send(model, ThreadViewMessage.ShowedEarlier())
    assert.strictEqual(asked.model.shown, 40, 'the hidden rows stay hidden while the scroll moves')
    assert.isTrue(asked.model.due.earlier)
    assert.deepStrictEqual(reads(asked), [], 'no page is left to ask for: every row is already loaded')
    rests()
    const landed = send(asked.model, ThreadViewMessage.ScrollRested())
    assert.strictEqual(landed.model.shown, 80)
    assert.isFalse(landed.model.due.earlier)
  })

  it('reads the later page ahead and joins it at rest, in one step', () => {
    const stopped: ThreadViewModel = { ...opened(range(1, 80)), later: 80, latest: 400, trimmed: true }
    scrollMotion.hold()
    const asked = send(stopped, ThreadViewMessage.ShowedLater())
    assert.deepStrictEqual(reads(asked), ['LoadLater'])
    assert.include(names(asked), 'WatchPage')
    assert.isTrue(asked.model.due.later)
    assert.strictEqual(asked.model.later, 80)

    const answer = ThreadViewMessage.ReceivedLater({ threadId: 't1', opened: stopped.opened, cursor: 80, messages: range(81, 160), next: 160 })
    const held = send(asked.model, answer)
    assert.strictEqual(held.model.messages.length, 80, 'the answer joins nothing while the scroll moves')
    assert.strictEqual(held.model.later, 80)
    assert.strictEqual(held.model.kept.later?.at, 80)
    assert.deepStrictEqual(reads(send(held.model, ThreadViewMessage.ShowedLater())), [], 'the kept page is not asked for twice')

    rests()
    const landed = send(held.model, ThreadViewMessage.ScrollRested())
    assert.deepStrictEqual(
      seqs(landed.model),
      range(1, 160).map(item => item.seq),
    )
    assert.strictEqual(landed.model.later, 160)
    assert.strictEqual(landed.model.shown, 160)
    assert.isNull(landed.model.kept.later)
    assert.isFalse(landed.model.due.later)
  })

  it('lands a later page asked at rest and answered while the scroll moves when the scroll rests', () => {
    const stopped: ThreadViewModel = { ...opened(range(1, 80)), later: 80, latest: 400, trimmed: true }
    const asked = send(stopped, ThreadViewMessage.ShowedLater())
    assert.deepStrictEqual(reads(asked), ['LoadLater'])
    scrollMotion.hold()
    const answer = ThreadViewMessage.ReceivedLater({ threadId: 't1', opened: stopped.opened, cursor: 80, messages: range(81, 160), next: 160 })
    const held = send(asked.model, answer)
    assert.strictEqual(held.model.messages.length, 80, 'the answer joins nothing while the scroll moves')
    assert.strictEqual(held.model.kept.later?.at, 80)
    assert.isTrue(held.model.due.later)

    rests()
    const landed = send(held.model, ThreadViewMessage.ScrollRested())
    assert.deepStrictEqual(
      seqs(landed.model),
      range(1, 160).map(item => item.seq),
      'the kept page joins when the scroll rests',
    )
    assert.strictEqual(landed.model.later, 160)
    assert.isNull(landed.model.kept.later)
  })

  it('lets an empty page advance its cursor at rest and joins nothing', () => {
    const model = opened()
    scrollMotion.hold()
    const asked = send(model, ThreadViewMessage.ShowedEarlier())
    const held = send(asked.model, ThreadViewMessage.ReceivedEarlier({ threadId: 't1', opened: model.opened, cursor: 321, messages: [], next: null }))
    assert.strictEqual(held.model.earlier, 321)
    rests()
    const landed = send(held.model, ThreadViewMessage.ScrollRested())
    assert.isNull(landed.model.earlier)
    assert.strictEqual(landed.model.messages.length, timelinePage)
  })

  it('holds the trimming of a window over its limit until the scroll rests', () => {
    const big = { ...opened(range(1, 300)), shown: timelinePage }
    scrollMotion.hold()
    const late = send(big, ThreadViewMessage.MeasuredWindow({ threadId: 't1', opened: big.opened, from: 'm51', until: 'm251' }))
    assert.strictEqual(late.model.messages.length, 300, 'no row is let go while the scroll moves')
    assert.strictEqual(late.model.due.trim, windowLimit)
    assert.deepStrictEqual(names(late), [])

    rests()
    const measured = send(late.model, ThreadViewMessage.ScrollRested())
    assert.deepStrictEqual(names(measured), ['MeasureWindow'], 'the measure runs once at rest')
    assert.strictEqual(measured.model.messages.length, 300)
    const trimmed = send(measured.model, ThreadViewMessage.MeasuredWindow({ threadId: 't1', opened: big.opened, from: 'm51', until: 'm251' }))
    assert.strictEqual(trimmed.model.messages.length, 200)
    assert.strictEqual(trimmed.model.messages[0]?.seq, 51)
    assert.strictEqual(trimmed.model.messages.at(-1)?.seq, 250)
  })

  it('holds a measure that `bounded` would ask for while the scroll moves', () => {
    const big = { ...opened(range(1, 300)), shown: timelinePage }
    scrollMotion.hold()
    const delta = send(big, received({ _tag: 'Delta', message: message(301), cursor: 301 }))
    assert.notInclude(names(delta), 'MeasureWindow')
    assert.strictEqual(delta.model.messages.length, 301)
    assert.strictEqual(delta.model.due.trim, windowLimit)
  })

  it('never holds a programmatic jump or the return to the newest message', () => {
    const stopped: ThreadViewModel = { ...opened(range(1, 80)), later: 80, latest: 400, trimmed: true }
    scrollMotion.hold()
    const returned = send(stopped, ThreadViewMessage.ReturnedToNewest())
    assert.deepStrictEqual(reads(returned), ['LoadTail'])
    const answered = send(returned.model, ThreadViewMessage.ReceivedTail({ threadId: 't1', opened: stopped.opened, messages: range(321, 400), next: 321 }))
    assert.deepStrictEqual(
      seqs(answered.model),
      range(321, 400).map(item => item.seq),
      'the newest page lands while the scroll moves',
    )
    assert.isNull(answered.model.later)

    const landed = send({ ...opened(), landing: true }, ThreadViewMessage.LandedOnNewest())
    assert.isFalse(landed.model.landing, 'the jump settles while the scroll moves')

    const around = send(opened(), { _tag: 'RevealedMessage', messageId: 'm5', root: 'thread-scroll' })
    assert.deepStrictEqual(reads(around), ['LoadAround'])
    const there = send(
      around.model,
      ThreadViewMessage.ReceivedAround({ threadId: 't1', opened: around.model.opened, messageId: 'm5', seq: 0, messages: range(1, 80), next: 80 }),
    )
    assert.deepStrictEqual(
      seqs(there.model),
      range(1, 80).map(item => item.seq),
      'the jump page replaces the window while the scroll moves',
    )
  })

  it('lands nothing before the scroll rests', () => {
    const base = opened()
    const held = { ...base, due: { ...base.due, earlier: true } }
    const step = send(held, ThreadViewMessage.ScrollRested())
    assert.strictEqual(step.model.due.earlier, true, 'a rest event during a move is ignored')
  })
})

describe('the history reserve during a scroll', () => {
  const measured = (model: ThreadViewModel, room: number, capacity = 1000, page = 300) =>
    send(model, ThreadViewMessage.HistoryMeasured({ threadId: 't1', opened: model.opened, room, capacity, page, landed: false })).model

  const page = (from: number, count = timelinePage) => range(from, from + count - 1)

  it('lands an older page during motion when the reserve can hold it, spending the reserve by its height', () => {
    const model = measured(opened(), 1000, 1000, 300)
    scrollMotion.hold()
    const asked = send(model, ThreadViewMessage.ShowedEarlier())
    const answer = ThreadViewMessage.ReceivedEarlier({
      threadId: 't1',
      opened: model.opened,
      cursor: 321,
      messages: page(241),
      next: 241,
    })
    const landed = send(asked.model, answer)
    assert.strictEqual(landed.model.messages.length, 160, 'the page joins while the scroll moves')
    assert.strictEqual(landed.model.earlier, 241)
    assert.isNull(landed.model.kept.earlier)
    assert.strictEqual(landed.model.reserve?.room, 700, 'the reserve gives up exactly one page height')
    assert.strictEqual(landed.model.reserve?.capacity, 1000)
    assert.isFalse(landed.model.due.earlier)
  })

  it('keeps a page too tall for the reserve held until the scroll rests, then refills the reserve', () => {
    const model = measured(opened(), 250, 1000, 300)
    scrollMotion.hold()
    const asked = send(model, ThreadViewMessage.ShowedEarlier())
    const answer = ThreadViewMessage.ReceivedEarlier({
      threadId: 't1',
      opened: model.opened,
      cursor: 321,
      messages: page(241),
      next: 241,
    })
    const held = send(asked.model, answer)
    assert.strictEqual(held.model.messages.length, timelinePage, 'a page taller than the room waits')
    assert.deepStrictEqual(
      held.model.kept.earlier?.messages.map(item => item.seq),
      page(241).map(item => item.seq),
    )
    rests()
    const landed = send(held.model, ThreadViewMessage.ScrollRested())
    assert.strictEqual(landed.model.messages.length, timelinePage * 2)
    assert.strictEqual(landed.model.earlier, 241)
    assert.strictEqual(landed.model.reserve?.room, 1000, 'the reserve is full again at rest')
  })

  it('fills the reserve back up when the scroll rests after pages landed in motion', () => {
    const model = measured(opened(), 1000, 1000, 300)
    scrollMotion.hold()
    const answer = ThreadViewMessage.ReceivedEarlier({
      threadId: 't1',
      opened: model.opened,
      cursor: 321,
      messages: page(241),
      next: 241,
    })
    const landed = send(model, answer)
    assert.strictEqual(landed.model.reserve?.room, 700)
    rests()
    const rested = send(landed.model, ThreadViewMessage.ScrollRested())
    assert.strictEqual(rested.model.reserve?.room, rested.model.reserve?.capacity)
  })

  it('keeps the reserve until rest when the first message of the thread is loaded', () => {
    const model = measured(opened(range(81, 160)), 1000, 1000, 300)
    scrollMotion.hold()
    const asked = send(model, ThreadViewMessage.ShowedEarlier())
    const answer = ThreadViewMessage.ReceivedEarlier({
      threadId: 't1',
      opened: model.opened,
      cursor: 81,
      messages: page(1),
      next: null,
    })
    const held = send(asked.model, answer)
    assert.strictEqual(held.model.messages.length, timelinePage, 'the last page waits for rest')
    assert.isTrue(Recording.timeline(held.model).earlier, 'the reserve stays while the scroll moves')
    rests()
    const landed = send(held.model, ThreadViewMessage.ScrollRested())
    assert.strictEqual(landed.model.messages.length, timelinePage * 2)
    assert.isNull(landed.model.earlier)
    assert.isFalse(Recording.timeline(landed.model).earlier, 'the reserve goes at rest')
  })
})
