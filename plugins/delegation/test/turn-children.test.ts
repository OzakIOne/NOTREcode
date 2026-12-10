import { assert, describe, it } from '@effect/vitest'
import type { ToolView } from '@maocode/runtime-contracts/ui'
import type { Message } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import { ChildOutcome, cliTurnChildren, oneLine } from '../src/turn-children.ts'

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
          ['c', 'Run the tests', 'Run the tests', 'failed', 'Failed', 400, 'c'],
          ['d', 'Still going', 'Still going', 'running', null, null, 'd'],
        ],
      )
      assert.isTrue(rows.every(row => row.source === 'cli' && row.threadId === null && row.startedAt === 100))
      assert.strictEqual(rows[0]?.detail, 'Found 3 slots.\nMore detail', 'a row opens to the whole answer')
      assert.strictEqual(rows[2]?.detail, 'tests crashed', 'a failed row says Failed and opens to its error')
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

  it.effect("a failure's row reads a verdict from the error's tag or the run's end, never the raw error", () =>
    Effect.sync(() => {
      const raw = 'ModelError: scripted rejected the request: scripted invalid request — Check the model id and request options.'
      assert.strictEqual(ChildOutcome.verdict({ cancelled: false, error: raw }), 'Failed · the model rejected the request')
      assert.strictEqual(ChildOutcome.verdict({ cancelled: false, error: 'TimeoutError: no answer in 120s' }), 'Timed out')
      assert.strictEqual(ChildOutcome.verdict({ cancelled: true, error: 'Stopped from its turn' }), 'Cancelled')
      assert.strictEqual(ChildOutcome.verdict({ cancelled: false, error: 'Interrupted: by a person' }), 'Cancelled')
      assert.strictEqual(ChildOutcome.verdict({ cancelled: false, error: 'the disk is full' }), 'Failed')
      assert.strictEqual(ChildOutcome.verdict({ cancelled: false, error: null }), 'Failed')
    }),
  )

  it.effect("a running child's step reads as the timeline's row of that call: the declared label and summary, else generic", () =>
    Effect.sync(() => {
      const run: ToolView = { _tag: 'ToolView', plugin: 'tools-core', id: 'shell.run', tool: 'shell.run', label: 'Run', summary: ['{input.command}'] }
      const views = new Map([['shell.run', run]])
      const calls = [
        step('child', 1, 100, [{ _tag: 'ToolCall', callId: 'x', tool: 'fs.read', input: { path: 'a.ts' } }]),
        step('child', 2, 200, [{ _tag: 'ToolCall', callId: 'y', tool: 'shell.run', input: { command: 'sleep 30', cwd: '/tmp' } }]),
      ]
      assert.strictEqual(ChildOutcome.currentStep({ messages: calls, views }), 'Run sleep 30', 'never the raw tool id')
      assert.strictEqual(ChildOutcome.currentStep({ messages: calls, views: new Map() }), 'Shell run sleep 30', 'undeclared: the generic label')
      assert.strictEqual(ChildOutcome.currentStep({ messages: calls.slice(0, 1), views }), 'Fs read a.ts')
      assert.strictEqual(ChildOutcome.currentStep({ messages: [], views }), null, 'before its first call')
    }),
  )

  it.effect('a failed CLI subagent cannot be retried from maocode, and says where it can', () =>
    Effect.sync(() => {
      const rows = cliTurnChildren({ messages, runId: 'run-1', turnSettled: true })
      assert.match(rows.find(row => row.id === 'c')?.retryBlockedBy ?? '', /^Claude Code ran this subagent/u)
      assert.strictEqual(rows.find(row => row.id === 'a')?.retryBlockedBy, null)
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
