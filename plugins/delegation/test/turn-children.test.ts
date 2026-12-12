import { assert, describe, it } from '@effect/vitest'
import type { ToolView } from '@maocode/runtime-contracts/ui'
import type { Message } from '@maocode/threads/contracts'
import { Effect, type Schema } from 'effect'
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

/** What the runtime posts with each call that starts a subagent: the reader takes a subagent from it, never from a tool name. */
const startOf = (callId: string): Message['parts'][number] => ({
  _tag: 'Extension',
  kind: 'agent.subagent',
  data: { parent: callId, activity: { _tag: 'Started', background: false, name: null, task: null, model: null } },
})

const messages: ReadonlyArray<Message> = [
  step('run-1', 1, 100, [
    { _tag: 'ToolCall', callId: 'a', tool: 'Agent', input: { description: 'Map the delegation plugin', prompt: 'Read plugins/delegation…' } },
    { _tag: 'ToolCall', callId: 'b', tool: 'Agent', input: { prompt: '\n  Find the DSH run fold\nand report' } },
    { _tag: 'ToolCall', callId: 'c', tool: 'Task', input: { description: 'Run the tests' } },
    { _tag: 'ToolCall', callId: 'd', tool: 'Agent', input: { description: 'Still going' } },
    { _tag: 'ToolCall', callId: 'r', tool: 'Read', input: { file_path: 'x' } },
    startOf('a'),
    startOf('b'),
    startOf('c'),
    startOf('d'),
  ]),
  step('run-1', 2, 200, [{ _tag: 'ToolResult', callId: 'a', output: { content: [{ text: 'Found 3 slots.\nMore detail' }] }, isError: false }]),
  // A background subagent ends with its `task_notification`, which the runtime maps to the call's result.
  step('run-1', 3, 300, [{ _tag: 'ToolResult', callId: 'b', output: { status: 'completed', summary: 'The fold lives in run-fold-model.ts' }, isError: false }]),
  step('run-1', 4, 400, [{ _tag: 'ToolResult', callId: 'c', output: { status: 'failed', summary: 'tests crashed' }, isError: true }]),
  step('run-2', 1, 500, [{ _tag: 'ToolCall', callId: 'z', tool: 'Agent', input: { description: 'Another turn' } }, startOf('z')]),
]

describe('the CLI subagents of a turn', () => {
  // Owner 2026-12-12: resuming a background agent with SendMessage read as a new subagent named "Agent".
  it.effect('a SendMessage resuming a background agent is that agent at work again, never a new subagent', () =>
    Effect.sync(() => {
      const backgroundStart = (callId: string): Message['parts'][number] => ({
        _tag: 'Extension',
        kind: 'agent.subagent',
        data: { parent: callId, activity: { _tag: 'Started', background: true, name: 'Land the stack', task: null, model: null } },
      })
      const resumed = [
        step('run-1', 1, 100, [{ _tag: 'ToolCall', callId: 'launch', tool: 'Agent', input: { description: 'Land the stack' } }, backgroundStart('launch')]),
        step('run-1', 2, 110, [
          { _tag: 'ToolResult', callId: 'launch', output: 'Async agent launched successfully.\nagentId: a42 (internal ID)', isError: false },
        ]),
        step('run-2', 1, 200, [
          { _tag: 'ToolCall', callId: 'resume', tool: 'SendMessage', input: { to: 'a42', message: 'go on' } },
          backgroundStart('resume'),
          { _tag: 'ToolCall', callId: 'lost', tool: 'SendMessage', input: { to: 'a-gone', message: 'hello?' } },
          backgroundStart('lost'),
        ]),
        step('run-2', 2, 210, [{ _tag: 'ToolResult', callId: 'resume', output: '{"success":true}', isError: false }]),
      ]
      assert.deepStrictEqual(cliTurnChildren({ messages: resumed, runId: 'run-2', turnSettled: false }), [], 'a resume is no subagent of its own turn')
      const [launch, ...rest] = cliTurnChildren({ messages: resumed, runId: 'run-1', turnSettled: true, now: 300 })
      assert.lengthOf(rest, 0)
      assert.strictEqual(launch?.name, 'Land the stack')
      assert.strictEqual(launch?.state, 'running', 'started again by the resume, it is at work again')
    }),
  )

  it.effect("lists the turn's Agent calls with task, state and one-line outcome, and leaves other turns' calls out", () =>
    Effect.sync(() => {
      const rows = cliTurnChildren({ messages, runId: 'run-1', turnSettled: false })
      assert.deepStrictEqual(
        rows.map(row => [row.id, row.name, row.task, row.state, row.result, row.finishedAt, row.callId]),
        [
          ['a', 'Map the delegation plugin', 'Read plugins/delegation…', 'finished', 'Found 3 slots.', 200, 'a'],
          ['b', 'Agent', 'Find the DSH run fold', 'finished', 'The fold lives in run-fold-model.ts', 300, 'b'],
          ['c', 'Run the tests', 'Run the tests', 'failed', 'Failed · tests crashed', 400, 'c'],
          ['d', 'Still going', 'Still going', 'running', null, null, 'd'],
        ],
      )
      assert.isTrue(rows.every(row => row.source === 'cli' && row.threadId === null && row.startedAt === 100))
      assert.strictEqual(rows[0]?.detail, 'Found 3 slots.\nMore detail', 'a row opens to the whole answer')
      assert.strictEqual(rows[2]?.detail, 'tests crashed', 'a failed row says Failed with the words the CLI reported, and opens to them whole')
      assert.strictEqual(rows[3]?.detail, null)
    }),
  )

  // Owner 2026-12-11: the subagent rows showed no model: a Claude Code `Agent` call rarely names one, and its subagent
  // runs on the turn's own model, which every message of the turn is stamped with.
  it.effect("names the model a subagent runs on: the call's own, else the turn's the call message was stamped with", () =>
    Effect.sync(() => {
      const stamped: Message = {
        ...step('run-9', 1, 100, [
          { _tag: 'ToolCall', callId: 'x', tool: 'Agent', input: { description: 'Inherits' } },
          { _tag: 'ToolCall', callId: 'y', tool: 'Agent', input: { description: 'Picks haiku', model: 'haiku' } },
          startOf('x'),
          startOf('y'),
        ]),
      }
      const withModel: Message = {
        ...stamped,
        parts: stamped.parts.map(part =>
          part._tag === 'Extension' && part.kind === 'agent.step'
            ? { ...part, data: { runId: 'run-9', step: 1, model: { model: 'claude-opus-5-5', provider: 'claude-code', effort: null } } }
            : part,
        ),
      }
      const rows = cliTurnChildren({ messages: [withModel], runId: 'run-9', turnSettled: false })
      assert.deepStrictEqual(
        rows.map(row => [row.id, row.model]),
        [
          ['x', 'claude-code/claude-opus-5-5'],
          ['y', 'haiku'],
        ],
      )
      assert.isNull(cliTurnChildren({ messages: [stamped], runId: 'run-9', turnSettled: false })[0]?.model ?? null, 'an unstamped turn names none')
    }),
  )

  // Owner 2026-12-11: four live forks read "succeeded" while each waited on its own background check. Claude Code
  // reports a background subagent `completed` each time it stops for now, and starts it again later.
  describe('a background subagent that reported for now', () => {
    const sub = (stepNo: number, at: number, activity: Schema.Json) =>
      step('run-9', stepNo, at, [{ _tag: 'Extension', kind: 'agent.subagent', data: { parent: 'fork', activity } }])
    const launched = [
      step('run-9', 1, 100, [{ _tag: 'ToolCall', callId: 'fork', tool: 'Agent', input: { description: 'Land web-media stack' } }]),
      sub(2, 110, { _tag: 'Started', background: true, name: null, task: null, model: null }),
      sub(3, 120, { _tag: 'ToolCall', callId: 'check', tool: 'Bash', input: { command: 'node --run check' } }),
      // The command's own background task, and its launch answer: it still runs.
      step('run-9', 4, 121, [{ _tag: 'Extension', kind: 'agent.subagent', data: { parent: 'check', activity: { _tag: 'Backgrounded' } } }]),
      sub(5, 122, { _tag: 'ToolResult', callId: 'check', output: { text: 'Command running in background with ID: b7mpba04t.' }, isError: false }),
      step('run-9', 6, 130, [
        { _tag: 'ToolResult', callId: 'fork', output: { status: 'completed', summary: 'Waiting on `b7mpba04t` (the stack check).' }, isError: false },
      ]),
    ]
    const rowOf = (messages: ReadonlyArray<Message>) => cliTurnChildren({ messages, runId: 'run-9', turnSettled: true, now: 200 })[0]

    it.effect('stays running while its own background command runs, and says what it waits on', () =>
      Effect.sync(() => {
        assert.lengthOf(cliTurnChildren({ messages: launched, runId: 'run-9', turnSettled: true, now: 200 }), 1, 'a background command is no subagent')
        const row = rowOf(launched)
        assert.strictEqual(row?.state, 'running')
        assert.strictEqual(row?.current, 'Waiting on `b7mpba04t` (the stack check).')
        assert.strictEqual(row?.steps.find(each => each.kind === 'tool')?.state, 'running', 'its background command still runs')
      }),
    )

    it.effect('succeeds once that command ended and nothing started it again', () =>
      Effect.sync(() => {
        const ended = step('run-9', 7, 140, [{ _tag: 'ToolResult', callId: 'check', output: { status: 'completed', summary: 'check' }, isError: false }])
        assert.strictEqual(rowOf([...launched, ended])?.state, 'finished')
      }),
    )

    it.effect('is running again once Claude Code starts it again after it reported', () =>
      Effect.sync(() => {
        const ended = step('run-9', 7, 140, [{ _tag: 'ToolResult', callId: 'check', output: { status: 'completed', summary: 'check' }, isError: false }])
        assert.strictEqual(
          rowOf([...launched, ended, sub(8, 150, { _tag: 'Started', background: true, name: null, task: null, model: null })])?.state,
          'running',
        )
      }),
    )
  })

  it.effect('a call the CLI never answered failed once its turn settled', () =>
    Effect.sync(() => {
      const rows = cliTurnChildren({ messages, runId: 'run-1', turnSettled: true })
      assert.strictEqual(rows.find(row => row.id === 'd')?.state, 'failed')
      assert.deepStrictEqual(cliTurnChildren({ messages, runId: 'run-3', turnSettled: true }), [])
    }),
  )

  it.effect('a background subagent whose answer a later wake run posted is finished, not failed, under its turn', () =>
    Effect.sync(() => {
      // A warm session: the turn settled after launching the subagent, its `task_notification` arrived in a wake run.
      const woken = [
        step('run-1', 1, 100, [{ _tag: 'ToolCall', callId: 'bg', tool: 'Agent', input: { description: 'count', run_in_background: true } }, startOf('bg')]),
        step('wake-1', 1, 900, [{ _tag: 'ToolResult', callId: 'bg', output: { status: 'completed', summary: 'counted' }, isError: false }]),
      ]
      const [row] = cliTurnChildren({ messages: woken, runId: 'run-1', turnSettled: true })
      assert.deepStrictEqual([row?.state, row?.result, row?.finishedAt], ['finished', 'counted', 900])
    }),
  )

  describe("a Claude Code subagent's own steps (agent.subagent parts)", () => {
    const sub = (activity: Record<string, Schema.Json>): Message['parts'][number] => ({
      _tag: 'Extension',
      kind: 'agent.subagent',
      data: { parent: 'bg', activity },
    })
    const launched = [
      step('run-1', 1, 100, [{ _tag: 'ToolCall', callId: 'bg', tool: 'Agent', input: { description: 'count' } }]),
      step('run-1', 2, 110, [sub({ _tag: 'Started', background: true, name: null, task: null, model: null })]),
      step('run-1', 3, 120, [sub({ _tag: 'ToolCall', callId: 'sh', tool: 'Bash', input: { command: 'sleep 20; echo counted' } })]),
    ]
    const answered = [
      ...launched,
      step('run-1', 4, 140, [sub({ _tag: 'ToolResult', callId: 'sh', output: { text: 'counted' }, isError: false })]),
      step('run-1', 5, 150, [sub({ _tag: 'Text', text: 'counted' })]),
    ]

    it.effect('a running one says the call it is on and lists its steps, newest last', () =>
      Effect.sync(() => {
        const [row] = cliTurnChildren({ messages: launched, runId: 'run-1', turnSettled: false })
        assert.strictEqual(row?.current, 'Bash sleep 20; echo counted')
        assert.deepStrictEqual(row?.steps, [{ kind: 'tool', text: 'Bash sleep 20; echo counted', state: 'running', at: 120 }])
        const [later] = cliTurnChildren({ messages: answered, runId: 'run-1', turnSettled: false })
        assert.deepStrictEqual(
          later?.steps.map(each => [each.kind, each.text, each.state]),
          [
            ['tool', 'Bash sleep 20; echo counted', 'finished'],
            ['text', 'counted', 'finished'],
          ],
        )
      }),
    )

    it.effect('a background one still runs after its turn settled, until it reports or goes silent past the ceiling', () =>
      Effect.sync(() => {
        const [row] = cliTurnChildren({ messages: launched, runId: 'run-1', turnSettled: true, now: 60_000 })
        assert.deepStrictEqual([row?.state, row?.current], ['running', 'Bash sleep 20; echo counted'])
        const [silent] = cliTurnChildren({ messages: launched, runId: 'run-1', turnSettled: true, now: 120 + 4 * 60 * 60 * 1000 })
        assert.strictEqual(silent?.state, 'failed')
      }),
    )

    it.effect('a finished one keeps its steps and reads no current step', () =>
      Effect.sync(() => {
        const done = [
          ...answered,
          step('wake-1', 1, 900, [{ _tag: 'ToolResult', callId: 'bg', output: { status: 'completed', summary: 'counted' }, isError: false }]),
        ]
        const [row] = cliTurnChildren({ messages: done, runId: 'run-1', turnSettled: true })
        // Its closing words are its answer: the opened row reads them once, not again as its last step.
        assert.deepStrictEqual([row?.state, row?.result, row?.current, row?.steps.map(each => each.kind)], ['finished', 'counted', null, ['tool']])
      }),
    )
  })

  // plans/work/subagents-all-runtimes.md S1: the runtime says which call started a subagent, and nesting is flat data.
  describe('the generic subagent contract (Started, Ended, nesting)', () => {
    const sub = (parent: string, stepNo: number, at: number, activity: Schema.Json) =>
      step('run-7', stepNo, at, [{ _tag: 'Extension', kind: 'agent.subagent', data: { parent, activity } }])
    const started = (name: string | null) => ({ _tag: 'Started', background: false, name, task: null, model: null })
    const rowsOf = (messages: ReadonlyArray<Message>, turnSettled = false) => cliTurnChildren({ messages, runId: 'run-7', turnSettled })

    it.effect('a call of a tool nobody hard-codes is a subagent row once its runtime posted Started, named by it', () =>
      Effect.sync(() => {
        const rows = rowsOf([
          step('run-7', 1, 100, [{ _tag: 'ToolCall', callId: 's', tool: 'spawnAgent', input: { prompt: 'scan the repo' } }]),
          sub('s', 2, 110, { _tag: 'Started', background: false, name: 'scan', task: 'Scan the repository', model: 'gpt-6.3-astra' }),
        ])
        assert.deepStrictEqual(
          rows.map(row => [row.id, row.name, row.task, row.model, row.parent, row.depth]),
          [['s', 'scan', 'Scan the repository', 'gpt-6.3-astra', null, 0]],
        )
      }),
    )

    it.effect('a background session with no wake stream settles with the parent, without inventing an answer', () =>
      Effect.sync(() => {
        const messages = [
          step('run-7', 1, 100, [{ _tag: 'ToolCall', callId: 's', tool: 'subagent', input: {} }]),
          sub('s', 2, 110, { ...started('child'), background: true, outlivesTurn: false }),
        ]
        assert.strictEqual(rowsOf(messages)[0]?.state, 'running')
        const row = rowsOf(messages, true)[0]
        assert.strictEqual(row?.state, 'finished')
        assert.strictEqual(row?.result, 'Ran in the background')
        assert.isNull(row?.detail)
      }),
    )

    it.effect('a call named Agent that its runtime posted no Started for is a plain step, not a row', () =>
      Effect.sync(() => {
        const rows = rowsOf([
          step('run-7', 1, 100, [
            { _tag: 'ToolCall', callId: 'plain', tool: 'Agent', input: { description: 'a tool of another runtime' } },
            { _tag: 'ToolCall', callId: 'real', tool: 'Agent', input: { description: 'real' } },
            startOf('real'),
          ]),
          sub('real', 2, 110, { _tag: 'ToolCall', callId: 'inner-plain', tool: 'Task', input: { description: 'no Started' } }),
        ])
        assert.deepStrictEqual(
          rows.map(row => row.id),
          ['real'],
        )
      }),
    )

    it.effect('Ended decides the outcome, though the start call answered at once', () =>
      Effect.sync(() => {
        const launched = [
          step('run-7', 1, 100, [{ _tag: 'ToolCall', callId: 's', tool: 'spawnAgent', input: {} }]),
          sub('s', 2, 110, started('scan')),
          step('run-7', 3, 120, [{ _tag: 'ToolResult', callId: 's', output: { text: 'spawned' }, isError: false }]),
        ]
        const [failed] = rowsOf([...launched, sub('s', 4, 300, { _tag: 'Ended', state: 'failed', text: 'boom' })])
        assert.deepStrictEqual([failed?.state, failed?.result, failed?.detail, failed?.finishedAt], ['failed', 'Failed · boom', 'boom', 300])
        const [cancelled] = rowsOf([...launched, sub('s', 4, 300, { _tag: 'Ended', state: 'cancelled', text: null })])
        assert.deepStrictEqual([cancelled?.state, cancelled?.result], ['failed', 'Cancelled'])
        const [finished] = rowsOf([...launched, sub('s', 4, 300, { _tag: 'Ended', state: 'finished', text: 'child' })], true)
        assert.deepStrictEqual([finished?.state, finished?.result], ['finished', 'child'])
      }),
    )

    it.effect("a subagent's own subagent is a row one level deeper, right after its parent", () =>
      Effect.sync(() => {
        const rows = rowsOf([
          step('run-7', 1, 100, [
            { _tag: 'ToolCall', callId: 'outer', tool: 'Agent', input: { description: 'outer' } },
            { _tag: 'ToolCall', callId: 'second', tool: 'Agent', input: { description: 'second' } },
            startOf('outer'),
            startOf('second'),
          ]),
          sub('outer', 2, 110, { _tag: 'ToolCall', callId: 'inner', tool: 'Agent', input: { description: 'inner', prompt: 'run echo inner' } }),
          sub('inner', 3, 120, started(null)),
          sub('inner', 4, 130, { _tag: 'ToolCall', callId: 'echo', tool: 'Bash', input: { command: 'echo inner' } }),
          sub('outer', 5, 140, { _tag: 'ToolResult', callId: 'inner', output: { content: [{ text: 'inner' }] }, isError: false }),
        ])
        assert.deepStrictEqual(
          rows.map(row => [row.id, row.name, row.parent, row.depth, row.state, row.result]),
          [
            ['outer', 'outer', null, 0, 'running', null],
            ['inner', 'inner', 'outer', 1, 'finished', 'inner'],
            ['second', 'second', null, 0, 'running', null],
          ],
        )
        assert.deepStrictEqual(
          rows[1]?.steps.map(each => each.text),
          ['Bash echo inner'],
        )
        // The call that started `inner` is its row, one level in: the outer's transcript does not list it again.
        assert.deepStrictEqual(rows[0]?.steps, [])
        assert.strictEqual(rows[0]?.current, null)
      }),
    )

    it.effect('nesting past three levels draws at three', () =>
      Effect.sync(() => {
        const chain = ['d1', 'd2', 'd3', 'd4'].flatMap((id, at) => [
          sub(at === 0 ? 'top' : `d${at}`, 2 + at * 2, 110 + at, { _tag: 'ToolCall', callId: id, tool: 'Agent', input: { description: id } }),
          sub(id, 3 + at * 2, 110 + at, started(id)),
        ])
        const rows = rowsOf([
          step('run-7', 1, 100, [{ _tag: 'ToolCall', callId: 'top', tool: 'Agent', input: { description: 'top' } }, startOf('top')]),
          ...chain,
        ])
        assert.deepStrictEqual(
          rows.map(row => [row.id, row.parent, row.depth]),
          [
            ['top', null, 0],
            ['d1', 'top', 1],
            ['d2', 'd1', 2],
            ['d3', 'd2', 3],
            ['d4', 'd3', 3],
          ],
        )
      }),
    )
  })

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
      assert.match(rows.find(row => row.id === 'c')?.retryBlockedBy ?? '', /^The CLI ran this subagent/u)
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
