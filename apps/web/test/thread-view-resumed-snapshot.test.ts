import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@notrecode/threads/contracts'
import { openThread, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { Schema } from 'effect'

/**
 * A redialed socket resumes the thread's watch from its cursor (`messages.watch` with `cursor` and `tail`): its snapshot
 * holds only what came after the cursor, and its `earlier` speaks of those messages alone. The page before the cached
 * rows is still unread, so the loaded window keeps its own cursor (owner 2026-12-15: after a tab came back, the timeline
 * ended a few rows above "Since you left" until a reload).
 */

const decode = Schema.decodeUnknownSync(ThreadViewMessage)

const message = (seq: number): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text: `#${seq}` }],
  author: { id: seq % 2 === 0 ? 'agent:default' : 'alice', kind: seq % 2 === 0 ? 'agent' : 'human', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq * 1_000,
})

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => message(from + index))

const snapshot = (messages: ReadonlyArray<Message>, earlier: number | null) =>
  decode({ _tag: 'ReceivedMessages', event: { _tag: 'Snapshot', thread: 't1', messages, cursor: messages.at(-1)?.seq ?? 0, earlier } })

const send = (model: ThreadViewModel, next: ThreadViewMessage) => ThreadViewPart.update(model, next)

/** The open's newest page of a 240-message thread: 161 to 240, with 160 messages before it. */
const opened = () => send(openThread(ThreadViewPart.init().model, 't1', 'Thread', undefined), snapshot(range(161, 240), 161)).model

describe('a resumed watch keeps the page cursor of the rows it adds to', () => {
  it('pages on from the oldest cached row after a resume brings two new messages', () => {
    const resumed = send(opened(), snapshot(range(241, 242), null)).model
    assert.strictEqual(resumed.earlier, 161)
    assert.deepStrictEqual(
      resumed.messages.map(item => item.seq),
      range(161, 242).map(item => item.seq),
    )
  })

  it('pages on from the oldest cached row after a resume that brought nothing', () => {
    assert.strictEqual(send(opened(), snapshot([], null)).model.earlier, 161)
  })

  it('takes the snapshot cursor when its page starts past the cached rows', () => {
    const jumped = send(opened(), snapshot(range(331, 410), 331)).model
    assert.strictEqual(jumped.earlier, 331)
    assert.strictEqual(jumped.messages[0]?.seq, 331)
  })
})

describe('a reader at the newest message stays there when the link comes back', () => {
  /** A thread opened on its line: read up to 100, so the page above the newest one was read to reach it. */
  const openedOnLine = () => {
    const known = send(
      openThread(ThreadViewPart.init().model, 't1', 'Thread', undefined),
      ThreadViewMessage.ReceivedContext({ me: 'alice', agentId: 'default', model: 'scripted/default', agents: {}, profiles: [] }),
    ).model
    const placed = send(known, ThreadViewMessage.ReceivedSeen({ thread: 't1', seq: 100, at: null })).model
    const opened = send(placed, snapshot(range(161, 240), 161))
    assert.include(
      opened.commands.map(command => command.name),
      'LoadEarlier',
      'the open reads up to its line',
    )
    return send(opened.model, decode({ _tag: 'ReceivedEarlier', threadId: 't1', opened: opened.model.opened, cursor: 161, messages: range(81, 160), next: 81 }))
      .model
  }

  it('is not taken back to the line the thread opened on when more than a page arrived meanwhile', () => {
    const back = send(openedOnLine(), snapshot(range(331, 410), 331))
    assert.strictEqual(back.model.messages.at(-1)?.seq, 410)
    assert.notInclude(
      back.commands.map(command => command.name),
      'LoadAround',
      'the line was reached by the open: a page read around it now would replace the newest messages',
    )
  })

  it('reads on upwards from the page it came back to', () => {
    const back = send(openedOnLine(), snapshot(range(331, 410), 331)).model
    const read = send(back, decode({ _tag: 'ReceivedEarlier', threadId: 't1', opened: back.opened, cursor: 331, messages: range(251, 330), next: 251 }))
    assert.deepStrictEqual(
      read.model.messages.map(item => item.seq),
      range(251, 410).map(item => item.seq),
    )
    assert.notInclude(
      read.commands.map(command => command.name),
      'LoadAround',
    )
  })
})

describe('a reopened thread keeps the page cursor of the rows it remembered', () => {
  it('pages on from the oldest remembered row when its newest page lands on them', () => {
    // Leave t1 for t2, then come back: the panel draws t1's remembered rows (161 to 240) at once, and the new watch's
    // newest page (163 to 242) lands on them. The 160 messages before 161 are still unread, so the first one, the
    // person's own ask, must stay reachable by scrolling up (owner 2026-12-21: a 348-message thread showed only agent answers).
    const away = openThread(opened(), 't2', 'Other', undefined)
    const back = send(openThread(away, 't1', 'Thread', undefined), snapshot(range(163, 242), 163)).model
    assert.strictEqual(back.earlier, 161)
    assert.strictEqual(back.messages[0]?.seq, 161)
  })
})
