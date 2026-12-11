import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@maocode/threads/contracts'
import { ExternalThreadHistory } from '../src/history.ts'

/**
 * Owner 2026-12-11: "resume" carried two answered questions as quotes ("ideally fix them", "ok"), and the CLI read only
 * "resume": a quote is an extension part, which the prompt dropped.
 */
const person = { kind: 'human', id: 'owner', installation: null } as const
const resume: Message = {
  id: 'm2',
  thread: 't1',
  seq: 2,
  author: person,
  parts: [
    { _tag: 'Text', text: 'resume' },
    { _tag: 'Extension', kind: 'quote', data: { text: 'Should I fix the red tests?', comment: 'ideally fix them', messageId: 'm1' } },
  ],
  onBehalfOf: null,
  correlationId: 'c2',
  at: 0,
}

describe('the prompt an external CLI reads', () => {
  it('carries the passages a person quoted and what they said about each', () => {
    const prompt = ExternalThreadHistory.promptOf([resume], { after: 1, through: 2, agent: 'claude-code' })
    assert.include(prompt, 'resume')
    assert.include(prompt, '> Should I fix the red tests?')
    assert.include(prompt, 'Comment: ideally fix them')
  })

  it('treats a message of quotes alone as input to answer', () => {
    const quotesOnly: Message = { ...resume, parts: resume.parts.filter(part => part._tag !== 'Text') }
    assert.strictEqual(ExternalThreadHistory.pendingThrough([quotesOnly], { after: 1, agent: 'claude-code' }), 2)
  })
})
