import { makeKernelWithBus } from '@maocode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin } from '@maocode/kernel'
import { awaitApproval, runKind, runsPlugin } from '@maocode/runs'
import { type ApprovalView, contributeUi, uiContributions } from '@maocode/runtime-contracts/ui'
import { threadsPlugin } from '@maocode/threads'
import { Effect, Schema } from 'effect'
import { inboxPlugin } from '../src/index.ts'
import { createThread, database, listInbox, startRun, takeUntil, upsertedByKind, watchInbox } from './harness.ts'

/**
 * A run waiting on a question its agent asked: the inbox row keeps the tool it waits on, and `inbox.list` hands it the
 * answers that tool's `ApprovalView` declares, filled from the run, so the web row draws them and `mao inbox` prints
 * their commands. A tool nobody declares keeps a row with no answers.
 */

const question: ApprovalView = {
  _tag: 'ApprovalView',
  plugin: 'asker',
  id: 'asker.approval.question',
  tool: 'question',
  decide: false,
  actions: [
    {
      label: 'Answer',
      command: 'page.panel.open',
      input: { kind: 'questions.questions', params: { thread: '$threadId' } },
      primary: true,
      cli: 'mao questions list --thread $threadId',
    },
    { label: 'Skip', command: 'runs.approve', input: { runId: '$runId' }, quiet: true, cli: 'mao runs approve $runId' },
  ],
}

/** Parks on a wait for `tool`, as a CLI's question parks its turn; the layout's base answer for `ui.contributions`. */
const asker = definePlugin({
  id: 'asker',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([
    contribute(uiContributions).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) }),
    contributeUi({ plugin: 'asker', entries: [question] }),
    ...runKind({
      kind: 'fixture.asks',
      description: 'Waits on a tool the person answers.',
      input: Schema.Struct({ tool: Schema.String }),
      output: Schema.Struct({}),
      run: input =>
        Effect.as(
          awaitApproval('codex asks: Which style?', { request: { tool: input.tool, input: { question: 'Which style?' }, cwd: null, agent: 'codex' } }),
          {},
        ),
    }),
  ]),
})

const plugins = () => [threadsPlugin, runsPlugin(), inboxPlugin, asker]

describe('a row waiting on a tool that declares its answers', () => {
  it.live('keeps the tool it waits on and lists the declared answers with the run filled in', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      const thread = yield* createThread(kernel)
      const inbox = yield* watchInbox(kernel, {})
      const run = yield* startRun(kernel, { kind: 'fixture.asks', input: { tool: 'question' }, threadId: thread.id })
      yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
      const [row] = (yield* listInbox(kernel, {})).items
      assert.strictEqual(row?.waitingOn, 'question')
      assert.deepStrictEqual(row?.answers, [
        {
          label: 'Answer',
          command: 'page.panel.open',
          input: { kind: 'questions.questions', params: { thread: thread.id } },
          primary: true,
          quiet: false,
          cli: `mao questions list --thread ${thread.id}`,
        },
        { label: 'Skip', command: 'runs.approve', input: { runId: run.runId }, primary: false, quiet: true, cli: `mao runs approve ${run.runId}` },
      ])
    }).pipe(Effect.provide(database)),
  )

  it.live('a tool nobody declares keeps a row with no answers', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      const thread = yield* createThread(kernel)
      const inbox = yield* watchInbox(kernel, {})
      yield* startRun(kernel, { kind: 'fixture.asks', input: { tool: 'fs.write' }, threadId: thread.id })
      yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
      const [row] = (yield* listInbox(kernel, {})).items
      assert.strictEqual(row?.waitingOn, 'fs.write')
      assert.isUndefined(row?.answers)
    }).pipe(Effect.provide(database)),
  )
})
