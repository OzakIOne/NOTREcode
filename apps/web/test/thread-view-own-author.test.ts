import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@notrecode/threads/contracts'
import { openThread, Recording, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { Option, Schema } from 'effect'
import { viewer } from '@notrecode/web-plugin/viewer'

/**
 * Who this page speaks for arrives with the connection's welcome, before any read can answer (`page-mount.ts`), and the
 * view takes it from there: a thread opened at that moment tells my own messages from someone else's from its first
 * draw. Without it, my message is drawn as somebody else's until the agents read lands — an author line appears and is
 * taken away, and a "Since you left" line is drawn above my own message (the reload's 21 px, `^snd8hgt2`).
 */

const decode = Schema.decodeUnknownSync(ThreadViewMessage)

const minute = 60_000

const message = (seq: number, author: string, kind: 'human' | 'agent'): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text: `#${seq}` }],
  author: { id: author, kind, installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq * minute,
})

const send = (model: ThreadViewModel, next: ThreadViewMessage) => ThreadViewPart.update(model, next)

/** The page speaks for `participant` for the length of `run`, as the shell's mount sets it before the view is built. */
const asParticipant = <A>(participant: string, run: () => A): A => {
  const before = viewer.participant
  viewer.participant = Option.some(participant)
  try {
    return run()
  } finally {
    viewer.participant = before
  }
}

/**
 * A thread opened while the agents read is still open: no `ReceivedContext` at all. Seen through 2, then my own message
 * at 3 and someone else's at 4, which is the arrival that draws the line.
 */
const openedUnread = () => {
  const opened = openThread(ThreadViewPart.init().model, 't1', 'Thread', undefined)
  const placed = send(opened, decode({ _tag: 'ReceivedSeen', thread: 't1', seq: 2, at: null })).model
  return send(
    placed,
    decode({
      _tag: 'ReceivedMessages',
      event: { _tag: 'Snapshot', thread: 't1', messages: [message(3, 'alice', 'human'), message(4, 'bob', 'human')], cursor: 4 },
    }),
  ).model
}

describe('a thread opened before its reads answered', () => {
  it('knows who the page speaks for, without the agents read', () => {
    asParticipant('alice', () => {
      assert.strictEqual(ThreadViewPart.init().model.me, 'alice', 'the view starts with the connection’s participant')
      assert.strictEqual(openThread(ThreadViewPart.init().model, 't1', 'Thread', undefined).me, 'alice', 'and so does a thread it opens')
    })
  })

  it('draws no author line and no "Since you left" line above my own message, and names the other person’s', () => {
    asParticipant('alice', () => {
      const items = Recording.timeline(openedUnread()).items
      const rows = items.flatMap(item => (item._tag === 'User' ? [item] : []))
      assert.deepStrictEqual(
        rows.map(row => row.author),
        [undefined, 'bob'],
        'my own message has no author line; the other person’s keeps its name',
      )
      const first = items.findIndex(item => item._tag === 'User')
      assert.isFalse(
        items.slice(0, first).some(item => item._tag === 'Since'),
        'no line above my own message',
      )
      assert.isTrue(
        items.slice(first).some(item => item._tag === 'Since'),
        'the line stays above the other person’s message',
      )
    })
  })
})
