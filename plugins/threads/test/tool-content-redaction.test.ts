import { assert, describe, it } from '@effect/vitest'
import { redactedArguments, redactedResult, redactToolContent } from '../src/contracts.ts'

const planted = 'curl -H "Authorization: Bearer sk-PLANTED-0123456789"'

describe('redactToolContent', () => {
  it('replaces the arguments and the result of every tool-shaped value, at any depth, and keeps the rest', () => {
    const page = {
      thread: 't1',
      messages: [
        {
          id: 'm1',
          parts: [
            { _tag: 'Text', text: 'running it' },
            { _tag: 'ToolCall', callId: 'c1', tool: 'shell.run', input: { command: planted } },
            { _tag: 'ToolResult', callId: 'c1', output: { stdout: planted }, isError: false },
          ],
        },
      ],
    }
    assert.deepStrictEqual(redactToolContent(page), {
      thread: 't1',
      messages: [
        {
          id: 'm1',
          parts: [
            { _tag: 'Text', text: 'running it' },
            { _tag: 'ToolCall', callId: 'c1', tool: 'shell.run', input: redactedArguments },
            { _tag: 'ToolResult', callId: 'c1', output: redactedResult, isError: false },
          ],
        },
      ],
    })
  })

  it('covers the agent progress event and the model prompt shapes', () => {
    const delivery = {
      _tag: 'Delivery',
      cursor: 3,
      event: { _tag: 'ToolCalled', runId: 'r', threadId: 't', step: 1, callId: 'c', operationId: 'x', input: planted },
    }
    const prompt = {
      messages: [
        { role: 'assistant', content: [{ _tag: 'ToolCall', id: 'c', name: 'shell_run', params: { command: planted } }] },
        { role: 'tool', content: [{ _tag: 'ToolResult', id: 'c', name: 'shell_run', result: planted, isError: false }] },
      ],
    }
    assert.notInclude(JSON.stringify(redactToolContent(delivery)), 'PLANTED')
    assert.notInclude(JSON.stringify(redactToolContent(prompt)), 'PLANTED')
    assert.include(JSON.stringify(redactToolContent(prompt)), 'shell_run', 'the tool name stays')
  })

  it('reads a text that names what tool calls ran as its other words', () => {
    const page = { messages: [{ parts: [{ _tag: 'Text', text: `Ended: ${planted}.`, redacted: 'Ended 1 command.' }] }] }
    assert.deepStrictEqual(redactToolContent(page), { messages: [{ parts: [{ _tag: 'Text', text: 'Ended 1 command.' }] }] })
  })

  it('returns the same value when nothing is tool-shaped', () => {
    const page = { messages: [{ parts: [{ _tag: 'Text', text: 'hi' }] }] }
    assert.strictEqual(redactToolContent(page), page)
  })
})
