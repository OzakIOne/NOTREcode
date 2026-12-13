import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { uiContributions } from '@notrecode/runtime-contracts/ui'
import { layoutPlugin } from '@notrecode/docklayout/plugin'

import { modelsPlugin, scriptedModels } from '@notrecode/models'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Fiber } from 'effect'
import { agentLoopPlugin, agentRun, questionsAnswer, questionsAsk, questionsList, turnsSummary, turnsTiming } from '../src/index.ts'

const model = 'scripted/default'
const question = 'Which database should we use?'

it.live(
  'runs a native turn with a question and summary without filesystem, path or docklayout',
  () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([
        threadsPlugin,
        runsPlugin(),
        modelsPlugin(),
        scriptedModels({
          turns: [
            { toolCalls: [{ name: 'questions_ask', params: { question, options: [{ label: 'SQLite' }] } }] },
            { text: ['We will use SQLite.'] },
            { text: ['Chose SQLite after asking the user'] },
          ],
        }),
        // No tools-core here: the question tool is the agent's own, registered by the loop.
        agentLoopPlugin({ defaultModel: model, turnSummary: { model }, agents: [{ id: 'default', tools: [questionsAsk.id] }] }),
      ])
      const generation = yield* kernel.generation
      assert.include(
        generation.plugins.map(plugin => plugin.id),
        'agent-loop',
        generation.diagnostics.join('\n'),
      )
      // No web shell: its UI rows are data the loop declares, and nothing registers a UI operation for them.
      const registered = new Set((yield* kernel.operations).map(operation => operation.id))
      assert.notInclude([...registered], 'ui.contributions')
      assert.notInclude([...registered], 'ui.module')
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Choose a database' })
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Ask me which database to use.' }] })
      const running = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true }).pipe(Effect.forkScoped)
      const pending = yield* kernel.invoke(questionsList, { threadId: thread.id }).pipe(Effect.repeat({ until: questions => questions.length > 0 }))
      const [asked] = pending
      assert.isDefined(asked)
      assert.strictEqual(asked.question, question)
      yield* kernel.invoke(questionsAnswer, { id: asked.id, selected: ['SQLite'] })
      const run = yield* Fiber.join(running)
      assert.strictEqual(run.state, 'completed')

      const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 100 })
      const result = page.messages.flatMap(message => message.parts).find(part => part._tag === 'ToolResult')
      assert.deepInclude(result, { _tag: 'ToolResult', isError: false })
      assert.deepInclude(result?.output, { status: 'answered', selected: ['SQLite'] })

      const timing = yield* kernel.invoke(turnsTiming, { threadId: thread.id })
      assert.deepStrictEqual(
        timing.calls.map(call => call.tool),
        ['questions.ask'],
      )
      const summary = yield* kernel.invoke(turnsSummary, { threadId: thread.id, runId: run.runId })
      assert.lengthOf(summary.turns, 1)
      assert.strictEqual(summary.turns[0]?.source, 'model')
      assert.match(summary.turns[0]?.line ?? '', /^Chose SQLite after asking the user · (?:\d+ms|\d+(?:\.\d)?s)$/)
    }).pipe(Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' }))),
  // Builds five plugins (two SQLite migrations) and runs three scripted model calls.
  10_000,
)

it.live('with a web shell loaded, the same loop declares its timeline islands', () =>
  Effect.gen(function* () {
    const kernel = yield* makeKernelWithBus([threadsPlugin, runsPlugin(), modelsPlugin(), layoutPlugin(), agentLoopPlugin({})])
    const generation = yield* kernel.generation
    assert.include(
      generation.plugins.map(plugin => plugin.id),
      'agent-loop',
      generation.diagnostics.join('\n'),
    )
    const entries = yield* kernel.invoke(uiContributions, {})
    assert.deepStrictEqual(
      entries.flatMap(entry => (entry._tag === 'ComposerCommand' || entry._tag === 'MentionSource' ? [] : [entry.id])),
      [
        // The threads plugin's thread list panel and its phone landing item (moved from apps/web, PP8 stage (a)).
        'threads',
        // Its row kind: Mod+. on a thread row lists the operations that take a thread.
        'threads.thread',
        'threads:landing',
        // Its thread header breadcrumb: the parent, the sub-threads and the work the thread is linked to.
        'threads.breadcrumb',
        // Its holds panel and the page command that opens it (moved from apps/web).
        'threads.holds',
        'page.threads.holds',
        // Its command palette tabs: Threads and Messages.
        'threads.threads',
        'threads.messages',
        'runs',
        'elsewhere',
        // The runs plugin's row kind, for run rows.
        'runs.run',
        // The models plugin's Settings section (moved from apps/web, round 12 B1).
        'models',
        // The turn's summary line and each tool call's timing (`turnSummary.footer` / `.toolTiming`).
        'turn-summary.footer',
        'turn-summary.tool-meta',
        'agent-loop.context-updated',
        // The Questions panel and the thread's Questions card (thread-questions, slice 3), the bare Ask row and its card.
        'questions.questions',
        'questions',
        'agent-loop.view.questions.ask',
        'questions.card',
      ],
    )
    // The composer's `/` commands the loop and the threads plugin contribute (DSH's /plan, /compact, /archive).
    assert.sameMembers(
      entries.flatMap(entry => (entry._tag === 'ComposerCommand' ? [entry.id] : [])),
      ['threads.archive', 'threads.fork', 'agent-loop.plan', 'agent-loop.compact'],
    )
  }).pipe(Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.provide(NodeServices.layer)),
)
