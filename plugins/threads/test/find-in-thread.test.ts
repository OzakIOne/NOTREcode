import { assert, describe, it } from '@effect/vitest'
import type { Message as ThreadMessage, MessageFindHit } from '../src/contracts.ts'
import { FindInThread } from '../src/ui/find-in-thread.ts'

/**
 * Find in thread's rules on their own: which messages and occurrences a query matches (the thread's own text always,
 * tool calls only with the toggle), where a search lands for a reader at the tail, and how a step wraps.
 */

const message = (seq: number, parts: ThreadMessage['parts']): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts,
  author: { id: 'alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})

const thread: ReadonlyArray<ThreadMessage> = [
  message(1, [{ _tag: 'Text', text: 'The watcher retries a failed read twice.' }]),
  message(2, [
    { _tag: 'Text', text: 'Two retries, then it gives up.' },
    { _tag: 'ToolCall', callId: 'c1', tool: 'fs.read', input: { path: 'retries.ts' } },
  ]),
  message(3, [{ _tag: 'ToolResult', callId: 'c1', output: { text: 'export const retries = 2' }, isError: false }]),
  message(4, [{ _tag: 'Text', text: 'Fixed the retry loop.' }]),
  message(5, [{ _tag: 'Text', text: 'Retry it, then retry again.' }]),
]

describe('find in thread', () => {
  it('finds every occurrence in a message’s own text, case-insensitively, oldest first', () => {
    const answer = FindInThread.matches({ messages: thread, query: 'Retry', kinds: ['user', 'agent'] })
    assert.deepStrictEqual(
      answer.matches.map(match => `${match.messageId}:${String(match.occurrence)}:${match.callId}`),
      ['m4:0:', 'm5:0:', 'm5:1:'],
    )
    assert.isFalse(answer.truncated)
  })

  it('a query typed further reads only the messages that held what was typed before', () => {
    const read: Array<number> = []
    const messages = thread.map(plain =>
      Object.defineProperty({ ...plain }, 'parts', {
        enumerable: true,
        get: () => {
          read.push(plain.seq)
          return plain.parts
        },
      }),
    )
    const kinds = ['user', 'agent', 'tools'] as const
    const search = (query: string, list: ReadonlyArray<ThreadMessage> = messages) => {
      read.length = 0
      const { matches } = FindInThread.matches({ messages: list, query, kinds })
      return { read: [...new Set(read)], matches }
    }
    assert.deepStrictEqual(search('retry').read, [1, 2, 3, 4, 5])
    const further = search('retry it')
    assert.deepStrictEqual(further.read, [4, 5], 'the other messages never said "retry"')
    assert.deepStrictEqual(further.matches, FindInThread.matches({ messages: [...thread], query: 'retry it', kinds }).matches)
    assert.deepStrictEqual(search('ret').read, [1, 2, 3, 4, 5], 'a shorter query starts over')
    assert.deepStrictEqual(search('retry', [...messages]).read, [1, 2, 3, 4, 5], 'so does a thread that moved')
  })

  it('a query typed further still reaches what the capped search did not read', () => {
    const many = [
      ...Array.from({ length: 501 }, (_, index) => message(index + 1, [{ _tag: 'Text', text: 'row' }])),
      message(502, [{ _tag: 'Text', text: 'rowan' }]),
    ]
    assert.isTrue(FindInThread.matches({ messages: many, query: 'row', kinds: ['user'] }).truncated)
    assert.deepStrictEqual(
      FindInThread.matches({ messages: many, query: 'rowa', kinds: ['user'] }).matches.map(match => match.seq),
      [502],
    )
  })

  it('leaves tool calls and their output out unless the toggle is on', () => {
    assert.deepStrictEqual(FindInThread.matches({ messages: thread, query: 'export', kinds: ['user', 'agent'] }).matches, [])
    const withTools = FindInThread.matches({ messages: thread, query: 'export', kinds: ['user', 'agent', 'tools'] })
    assert.deepStrictEqual(
      withTools.matches.map(match => `${match.messageId}:${match.callId}:${String(match.occurrence)}`),
      ['m3:c1:0'],
      'the result’s output, named by its call',
    )
  })

  it('searches only the scopes the segmented control names: people, the agent, or tool output', () => {
    const answer = {
      ...message(6, [{ _tag: 'Text', text: 'The agent retries once.' }]),
      author: { id: 'agent:default', kind: 'agent' as const, installation: null },
    }
    const messages = [...thread, answer]
    const userOnly = FindInThread.matches({ messages, query: 'The watcher', kinds: ['user'] })
    assert.deepStrictEqual(
      userOnly.matches.map(match => match.messageId),
      ['m1'],
    )
    assert.deepStrictEqual(
      FindInThread.matches({ messages, query: 'agent retries', kinds: ['agent'] }).matches.map(match => match.messageId),
      ['m6'],
    )
    assert.deepStrictEqual(FindInThread.matches({ messages, query: 'agent retries', kinds: ['user'] }).matches, [], 'the agent scope holds the answers')
    assert.deepStrictEqual(
      FindInThread.matches({ messages, query: 'export', kinds: ['tools'] }).matches.map(match => match.callId),
      ['c1'],
    )
    assert.deepStrictEqual(FindInThread.matches({ messages, query: 'export', kinds: ['user', 'agent'] }).matches, [])
  })

  it('matches nothing for a blank query', () => {
    assert.deepStrictEqual(FindInThread.matches({ messages: thread, query: '   ', kinds: ['user', 'agent', 'tools'] }), { matches: [], truncated: false })
  })

  it('lands a new search on the newest match at or above the reader, and Enter walks older', () => {
    const answer = FindInThread.matches({ messages: thread, query: 'e', kinds: ['user', 'agent'] })
    const count = answer.matches.length
    const at = FindInThread.initialIndex({ matches: answer.matches, readerSeq: 2 })
    assert.strictEqual(answer.matches[at]?.messageId, 'm2', 'the reader was at message 2: the newest match there or above')
    assert.strictEqual(FindInThread.step({ index: at, count, direction: 'older' }), at - 1, 'Enter steps older')
    assert.strictEqual(FindInThread.step({ index: at, count, direction: 'newer' }), at + 1, 'Shift+Enter steps newer')
    assert.strictEqual(FindInThread.step({ index: count - 1, count, direction: 'newer' }), 0, 'wraps at the newest')
    assert.strictEqual(FindInThread.step({ index: 0, count, direction: 'older' }), count - 1, 'wraps at the oldest')
    assert.strictEqual(FindInThread.initialIndex({ matches: [], readerSeq: 4 }), -1)
  })

  it('counts from the newest match, since the reader opens a thread at its tail', () => {
    assert.strictEqual(FindInThread.label({ index: 4, count: 5, truncated: false }), '1 of 5')
    assert.strictEqual(FindInThread.label({ index: 0, count: 5, truncated: false }), '5 of 5')
    assert.strictEqual(FindInThread.label({ index: 0, count: 0, truncated: false }), '0 of 0')
    assert.strictEqual(FindInThread.label({ index: 499, count: 500, truncated: true }), '1 of 500+')
  })

  it('expands a server hit’s count into its occurrences, newest answer first becoming oldest first', () => {
    const found: ReadonlyArray<MessageFindHit> = [
      { id: 'm5', seq: 5, callId: '', count: 2 },
      { id: 'm3', seq: 3, callId: 'c1', count: 1 },
    ]
    assert.deepStrictEqual(
      FindInThread.expand(found).map(match => `${match.messageId}:${match.callId}:${String(match.occurrence)}`),
      ['m3:c1:0', 'm5::0', 'm5::1'],
    )
  })

  it('merges the server’s list with the page’s text, never adding local tool matches to the server’s', () => {
    const local = [
      { messageId: 'm1', seq: 1, occurrence: 0, callId: '' },
      { messageId: 'm2', seq: 2, occurrence: 0, callId: '' },
      { messageId: 'm2', seq: 2, occurrence: 0, callId: 'c1' },
      { messageId: 'm3', seq: 3, occurrence: 0, callId: 'c1' },
    ]
    const fromServer = [{ messageId: 'm3', seq: 3, occurrence: 0, callId: 'c1' }]
    const withTools = FindInThread.merge({ local, messages: [], tools: fromServer, includeLocalTools: false })
    assert.deepStrictEqual(
      withTools.matches.map(match => `${match.messageId}:${match.callId}`),
      ['m1:', 'm2:', 'm3:c1'],
      'the server’s tool match is the truth; the cut page never adds its own tool matches beside it',
    )
    const fromPage = FindInThread.merge({ local, messages: [], tools: [], includeLocalTools: true })
    assert.deepStrictEqual(
      fromPage.matches.map(match => `${match.messageId}:${match.callId}`),
      ['m1:', 'm2:', 'm2:c1', 'm3:c1'],
      'before the server answers, the page’s matches show at once',
    )
    const both = FindInThread.merge({
      local: [{ messageId: 'm4', seq: 4, occurrence: 0, callId: '' }],
      messages: [{ messageId: 'm4', seq: 4, occurrence: 0, callId: '' }],
      tools: [],
      includeLocalTools: false,
    })
    assert.strictEqual(both.matches.length, 1, 'a match both sides hold is counted once')
  })

  it('keeps the newest 500 occurrences across both parts and calls that 500+', () => {
    const messages = Array.from({ length: 500 }, (_, index) => ({ messageId: `m${String(index + 1)}`, seq: index + 1, occurrence: 0, callId: '' }))
    const tools = [{ messageId: 'm501', seq: 501, occurrence: 0, callId: 'c1' }]
    const answer = FindInThread.merge({ local: [], messages, tools, includeLocalTools: false })
    assert.strictEqual(answer.matches.length, 500)
    assert.isTrue(answer.truncated)
    assert.strictEqual(answer.matches[0]?.seq, 2, 'the oldest is let go: the newest 500 are counted')
    assert.strictEqual(
      FindInThread.resultLabel({ query: 'x', index: 499, count: 500, truncated: answer.truncated, more: false, searching: false, failed: false }),
      '1 of 500+',
    )
  })

  it('combines a newer slice, an older slice or an update without counting a match twice', () => {
    const existing = [
      { messageId: 'm5', seq: 5, occurrence: 0, callId: '' },
      { messageId: 'm7', seq: 7, occurrence: 0, callId: '' },
    ]
    const older = [{ messageId: 'm1', seq: 1, occurrence: 0, callId: '' }]
    assert.deepStrictEqual(
      FindInThread.combine({ existing, fresh: older, mode: 'before', from: 5 }).map(match => match.seq),
      [1, 5, 7],
    )
    const newer = [{ messageId: 'm9', seq: 9, occurrence: 0, callId: '' }]
    assert.deepStrictEqual(
      FindInThread.combine({ existing: existing.map(match => ({ ...match, seq: match.seq - 4 })), fresh: newer, mode: 'after', from: 3 }).map(
        match => match.seq,
      ),
      [1, 3, 9],
      'matches after the cursor are replaced by the answer, never added twice',
    )
    assert.deepStrictEqual(
      FindInThread.combine({ existing: [], fresh: older, mode: 'initial' }).map(match => match.seq),
      [1],
    )
  })

  it('keeps the current match by its key when an older slice lands, so a settled position from the newest does not change', () => {
    const newer = Array.from({ length: 3 }, (_, index) => ({ messageId: `m${String(index + 10)}`, seq: 10 + index, occurrence: 0, callId: '' }))
    const anchor = newer[2]
    if (anchor === undefined) throw new Error('the fixture needs three matches')
    const first = FindInThread.keepIndex({ matches: newer, anchor: undefined, readerSeq: 12 })
    assert.strictEqual(FindInThread.label({ index: first, count: 3, truncated: false }), '1 of 3')
    const older = Array.from({ length: 2 }, (_, index) => ({ messageId: `m${String(index + 1)}`, seq: 1 + index, occurrence: 0, callId: '' }))
    const merged = [...older, ...newer]
    const kept = FindInThread.keepIndex({ matches: merged, anchor, readerSeq: 12 })
    assert.strictEqual(merged[kept]?.messageId, anchor.messageId, 'the same match stays current')
    assert.strictEqual(FindInThread.label({ index: kept, count: merged.length, truncated: true }), '1 of 5+', 'the position from the newest is unchanged')
  })

  it('keeps the listed match nearest the anchor when its own match is gone', () => {
    const matches = [10, 20, 30, 40].map(seq => ({ messageId: `m${String(seq)}`, seq, occurrence: 0, callId: '' }))
    const gone = (seq: number) => ({ messageId: 'gone', seq, occurrence: 0, callId: '' })
    assert.strictEqual(FindInThread.keepIndex({ matches, anchor: gone(32), readerSeq: 99 }), 2, 'the newest match at or before the anchor’s seq')
    assert.strictEqual(FindInThread.keepIndex({ matches, anchor: gone(5), readerSeq: 99 }), 0, 'none at or before it: the oldest listed')
    assert.strictEqual(FindInThread.keepIndex({ matches: [], anchor: gone(32), readerSeq: 99 }), -1, 'no matches: -1')
  })

  it('writes the count while still searching, says No results only when everything was searched, and keeps the count on failure', () => {
    const label = FindInThread.resultLabel
    assert.strictEqual(label({ query: '  ', index: -1, count: 0, truncated: false, more: false, searching: false, failed: false }), '')
    assert.strictEqual(label({ query: 'row', index: 0, count: 40, truncated: false, more: true, searching: true, failed: false }), '40 of 40+')
    assert.strictEqual(label({ query: 'row', index: 39, count: 40, truncated: false, more: true, searching: true, failed: false }), '1 of 40+')
    assert.strictEqual(label({ query: 'row', index: 127, count: 128, truncated: false, more: false, searching: false, failed: false }), '1 of 128')
    assert.strictEqual(label({ query: 'row', index: -1, count: 0, truncated: false, more: false, searching: false, failed: false }), 'No results')
    assert.strictEqual(label({ query: 'row', index: -1, count: 0, truncated: false, more: false, searching: true, failed: false }), 'Searching…')
    assert.strictEqual(
      label({ query: 'row', index: -1, count: 0, truncated: false, more: true, searching: false, failed: false }),
      'No results yet',
      'a slice with no match and more to search never says No results',
    )
    assert.strictEqual(
      label({ query: 'row', index: -1, count: 0, truncated: false, more: false, searching: false, failed: true }),
      '',
      'a failed search never claims no results',
    )
  })
})
