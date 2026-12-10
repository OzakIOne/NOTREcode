import { assert, describe, it } from '@effect/vitest'
import { ContextCards } from '@maocode/runtime-contracts/context-cards'
import { Schema } from 'effect'
import { delegationActivity } from '../src/contracts.ts'
import { subagentsCard } from '../src/ui-metadata.ts'

/**
 * The context column's Subagents card (owner round 39, t3code's "Lineage · 4 running"), drawn from a
 * `delegation.activity` answer decoded with the operation's own output Schema.
 */
const child = (threadId: string, title: string, startedAt: number) => ({
  threadId,
  runId: `run-${threadId}`,
  title,
  task: `Do ${title}`,
  agent: null,
  model: null,
  state: 'running',
  startedAt,
  toolCalls: 3,
  lastMessage: null,
  parentRunId: 'turn-1',
})

describe('the Subagents card', () => {
  it('is only a way to the panel while one works: no count (the composer stack says it), no rows (their turn lists them)', () => {
    const answer = Schema.decodeUnknownSync(Schema.Json)(
      Schema.encodeSync(delegationActivity.output)([child('c1', 'Share link docs', 100), child('c2', 'Share link tests', 300)]),
    )
    const card = ContextCards.view({ card: subagentsCard, answer, threadId: 'parent', since: 200 })
    assert.strictEqual(card?.summary, null)
    assert.strictEqual(card?.delta, null)
    assert.deepStrictEqual(card?.rows, [])
    assert.deepStrictEqual(card?.actions[0]?.input, { kind: 'subagents', params: { threadId: 'parent' } })
    assert.strictEqual(card?.actions[0]?.quiet, true)
    assert.strictEqual(card?.strip, 'never', "a phone's strip leaves it to the composer stack's line")
    assert.strictEqual(ContextCards.view({ card: subagentsCard, answer: [], threadId: 'parent' }), null)
  })
})
