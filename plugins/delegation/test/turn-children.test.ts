import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import { cliTurnChildren, oneLine } from '../src/turn-children.ts'

/** Claude Code's own subagents in a turn: its `Agent` calls, as the agent-runtimes plugin posts them, stamped per step. */

const agentOf = { id: 'agent:claude', kind: 'agent' as const, installation: null }
let seq = 0
const step = (runId: string, stepNo: number, at: number, parts: Message['parts']): Message => ({
  id: `m${++seq}`,
  thread: 't',
  seq,
  parts: [{ _tag: 'Extension', kind: 'agent.step', data: { runId, step: stepNo } }, ...parts],
  author: agentOf,
  onBehalfOf: null,
  correlationId: runId,
  at,
})

const messages: ReadonlyArray<Message> = [
  step('run-1', 1, 100, [
    { _tag: 'ToolCall', callId: 'a', tool: 'Agent', input: { description: 'Map the delegation plugin', prompt: 'Read plugins/delegation…' } },
    { _tag: 'ToolCall', callId: 'b', tool: 'Agent', input: { prompt: '\n  Find the DSH run fold\nand report' } },
    { _tag: 'ToolCall', callId: 'c', tool: 'Task', input: { description: 'Run the tests' } },
    { _tag: 'ToolCall', callId: 'd', tool: 'Agent', input: { description: 'Still going' } },
    { _tag: 'ToolCall', callId: 'r', tool: 'Read', input: { file_path: 'x' } },
  ]),
  step('run-1', 2, 200, [{ _tag: 'ToolResult', callId: 'a', output: { content: [{ text: 'Found 3 slots.\nMore detail' }] }, isError: false }]),
  // A background subagent ends with its `task_notification`, which the runtime maps to the call's result.
  step('run-1', 3, 300, [{ _tag: 'ToolResult', callId: 'b', output: { status: 'completed', summary: 'The fold lives in run-fold-model.ts' }, isError: false }]),
  step('run-1', 4, 400, [{ _tag: 'ToolResult', callId: 'c', output: { status: 'failed', summary: 'tests crashed' }, isError: true }]),
  step('run-2', 1, 500, [{ _tag: 'ToolCall', callId: 'z', tool: 'Agent', input: { description: 'Another turn' } }]),
]

describe('the CLI subagents of a turn', () => {
  it.effect("lists the turn's Agent calls with task, state and one-line outcome, and leaves other turns' calls out", () =>
    Effect.sync(() => {
      const rows = cliTurnChildren({ messages, runId: 'run-1', turnSettled: false })
      assert.deepStrictEqual(
        rows.map(row => [row.id, row.name, row.task, row.state, row.result, row.finishedAt, row.callId]),
        [
          ['a', 'Map the delegation plugin', 'Read plugins/delegation…', 'finished', 'Found 3 slots.', 200, 'a'],
          ['b', 'Agent', 'Find the DSH run fold', 'finished', 'The fold lives in run-fold-model.ts', 300, 'b'],
          ['c', 'Run the tests', 'Run the tests', 'failed', 'tests crashed', 400, 'c'],
          ['d', 'Still going', 'Still going', 'running', null, null, 'd'],
        ],
      )
      assert.isTrue(rows.every(row => row.source === 'cli' && row.threadId === null && row.startedAt === 100))
      assert.strictEqual(rows[0]?.detail, 'Found 3 slots.\nMore detail', 'a row opens to the whole answer')
      assert.strictEqual(rows[3]?.detail, null)
    }),
  )

  it.effect('a call the CLI never answered failed once its turn settled', () =>
    Effect.sync(() => {
      const rows = cliTurnChildren({ messages, runId: 'run-1', turnSettled: true })
      assert.strictEqual(rows.find(row => row.id === 'd')?.state, 'failed')
      assert.deepStrictEqual(cliTurnChildren({ messages, runId: 'run-3', turnSettled: true }), [])
    }),
  )

  it.effect('one line: the first non-empty line, whitespace folded, clipped', () =>
    Effect.sync(() => {
      assert.strictEqual(oneLine('\n\n  a   b \nc'), 'a b')
      assert.strictEqual(oneLine('x'.repeat(10), 5), 'xxxx…')
      assert.strictEqual(oneLine('  \n '), '')
    }),
  )
})
