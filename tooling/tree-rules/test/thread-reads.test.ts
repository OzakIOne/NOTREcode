import { assert, it } from '@effect/vitest'
import { threadReads } from '../rules/thread-reads.ts'

it('keeps the full prompt reader out of journal checks', () => {
  const text = "import { threadMessages as history } from './context.ts'"
  assert.isDefined(threadReads.scan({ path: 'plugins/agent-loop/src/turn.ts', text }))
  assert.isUndefined(threadReads.scan({ path: 'plugins/agent-loop/src/step-record.ts', text }))
})
