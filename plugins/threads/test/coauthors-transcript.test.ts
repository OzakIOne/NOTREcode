import { assert, describe, it } from '@effect/vitest'
import { messageText } from '../src/cli/message-text.ts'

/**
 * A co-typed send (multiplayer M41, D109) carries a `drafts.coauthors` part beside its words. A terminal transcript says
 * who typed it with its author, as the timeline's "with Lee" does, rather than printing the part's kind as a marker.
 */
describe('a co-typed message in a transcript', () => {
  it('prints who typed it with its author, never the part kind', () => {
    const line = [
      messageText.partText({ _tag: 'Text', text: 'ship the fix today' }),
      messageText.partText({
        _tag: 'Extension',
        kind: 'drafts.coauthors',
        data: {
          people: [
            { id: 'lee', kind: 'human' },
            { id: 'kim', kind: 'human' },
          ],
        },
      }),
    ].join(' ')
    assert.strictEqual(line, 'ship the fix today [with lee, kim]')
    assert.strictEqual(messageText.partText({ _tag: 'Extension', kind: 'drafts.coauthors', data: { people: 'not a list' } }), '')
  })
})

describe('a runtime-named thread marker in a transcript', () => {
  it('prints nothing', () => {
    assert.strictEqual(messageText.partText({ _tag: 'Extension', kind: 'agent.subagent-named', data: { title: 'code-review' } }), '')
  })
})

/**
 * A compaction's marker carries a summary of the messages before it (`plans/work/thread-notes-layout.md`). A terminal
 * transcript names it with the words the timeline's row uses, not its part kind; its sections are read from `--json`.
 */
describe('a compaction’s marker in a transcript', () => {
  it('reads as the row the timeline draws, whatever the marker holds', () => {
    const marker = {
      summary: 'SUMMARY-ONE',
      throughSeq: 2,
      pruned: [],
      tokensBefore: 2_400,
      tokensAfter: 40,
      sections: [{ title: 'topics', points: [{ text: 'One point.', seq: 1 }] }],
    }
    assert.strictEqual(messageText.partText({ _tag: 'Extension', kind: 'agent.compaction', data: marker }), '[context compacted]')
    assert.strictEqual(
      messageText.partText({ _tag: 'Extension', kind: 'agent.compaction', data: { summary: 'OLDER', throughSeq: 1, pruned: [] } }),
      '[context compacted]',
    )
  })
})
