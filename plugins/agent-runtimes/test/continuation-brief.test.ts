import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@maocode/threads/contracts'
import { ExternalThreadHistory } from '../src/history.ts'

/**
 * Owner 2026-12-11: a fresh CLI session on a thread the agent had worked in for hours got only "resume", and the agent
 * had no idea what it was doing. A fresh session is now told what it continues.
 */
const message = (seq: number, author: Message['author'], parts: Message['parts']): Message => ({
  id: `m${String(seq)}`,
  thread: 't1',
  seq,
  author,
  parts,
  onBehalfOf: null,
  correlationId: `c${String(seq)}`,
  at: 0,
})
const person = { kind: 'human', id: 'owner', installation: null } as const
const claude = { kind: 'agent', id: 'agent:claude-code', installation: null } as const
const brief = (messages: ReadonlyArray<Message>, after: number) =>
  ExternalThreadHistory.continuationOf(messages, { after, agent: 'claude-code', threadId: 't1', cause: 'a test', reach: 'tools' })

describe('the continuation brief of a fresh CLI session', () => {
  const thread = [
    message(1, person, [{ _tag: 'Text', text: 'port the settings page' }]),
    message(2, claude, [
      {
        _tag: 'ToolCall',
        callId: 'plan-1',
        tool: 'TodoWrite',
        input: {
          todos: [
            { content: 'read the old page', status: 'completed' },
            { content: 'write the new one', status: 'in_progress' },
          ],
        },
      },
    ]),
    message(3, claude, [{ _tag: 'ToolResult', callId: 'plan-1', output: 'ok', isError: false }]),
    message(4, claude, [{ _tag: 'Text', text: 'Read it; writing the new page next.' }]),
    message(5, claude, [{ _tag: 'ToolCall', callId: 'edit-1', tool: 'Edit', input: { file_path: 'src/settings.ts' } }]),
    message(6, person, [
      { _tag: 'Text', text: 'resume' },
      { _tag: 'Extension', kind: 'quote', data: { text: 'Keep the old route?', comment: 'no', messageId: 'm4' } },
    ]),
  ]

  it('recalls the plan, the requests with their quotes, the answers and the calls that never got a result', () => {
    const text = brief(thread, 5) ?? ''
    assert.isTrue(text.startsWith('<conversation-context source="maocode">'))
    assert.include(text, 'new claude-code session: a test')
    assert.include(text, '- [x] read the old page\n- [~] write the new one')
    assert.include(text, '[seq 1] port the settings page')
    assert.include(text, '[seq 4] Read it; writing the new page next.')
    assert.include(text, '- [seq 5] Edit')
    assert.notInclude(text, 'resume', 'the pending message is the prompt itself, not part of the recall')
    assert.include(text, '"cursor": 1, "limit": 100, "view": "text"', 'the cursor is exclusive: the oldest seq shown pages what is older')
  })

  it('names the CLI command when the session has no maocode tools, and who wrote a message that is not a person', () => {
    const peer = message(7, { kind: 'agent', id: 'agent:reviewer', installation: null }, [{ _tag: 'Text', text: 'looks fine' }])
    const text =
      ExternalThreadHistory.continuationOf([...thread, peer], { after: 7, agent: 'claude-code', threadId: 't1', cause: 'a test', reach: 'cli' }) ?? ''
    assert.include(text, 'Read older messages with `mao threads messages t1`.')
    assert.notInclude(text, 'messages_list')
    assert.include(text, '[seq 7] [agent:reviewer] looks fine')
  })

  it('is nothing on a thread the agent never answered', () => {
    assert.isNull(brief([message(1, person, [{ _tag: 'Text', text: 'hello' }])], 0))
  })

  it('keeps the newest messages within its budget', () => {
    const long = Array.from({ length: 40 }, (_, index) =>
      message(index + 1, person, [{ _tag: 'Text', text: `request ${String(index + 1)} ${'x'.repeat(400)}` }]),
    )
    const text = brief([...long, message(41, claude, [{ _tag: 'Text', text: 'on it' }])], 41) ?? ''
    assert.include(text, '[seq 40] request 40')
    assert.notInclude(text, '[seq 1] request 1 ')
    assert.isBelow(new TextEncoder().encode(text).length, 16_000)
  })
})
