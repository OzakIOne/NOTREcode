import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { WorkflowRunInput } from '../src/contracts.ts'

/**
 * How many steps of one layer a workflow runs at once is a choice, not a ceiling the contract hard-codes: a call may ask
 * for up to 8 (verification/evals/delegation-limits/README.md: 8 cost twice what 4 did for no gain), and the workflows concurrency setting (default 4) answers when it asks for nothing. Spend is the budgets
 * plugin's to limit.
 */
describe('workflows.run input', () => {
  const steps = [{ id: 'a', prompt: 'Do a' }]
  const decodes = (concurrency: number) => Schema.decodeUnknownExit(WorkflowRunInput)({ steps, concurrency })._tag === 'Success'

  it('accepts up to 8 steps at once and refuses more', () => {
    assert.isTrue(decodes(4))
    assert.isTrue(decodes(8))
    assert.isFalse(decodes(9))
    assert.isFalse(decodes(0))
  })
})
