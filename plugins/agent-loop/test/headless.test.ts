import { makeKernelWithBus } from '@maocode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { uiContributions, uiModule } from '@maocode/runtime-contracts/ui'
import { layoutPlugin } from '@maocode/docklayout/plugin'

import { modelsPlugin, scriptedModels } from '@maocode/models'
import { runsPlugin } from '@maocode/runs'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { threadsPlugin } from '@maocode/threads'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Fiber } from 'effect'
import { agentLoopPlugin, agentRun, questionsAnswer, questionsAsk, questionsList, turnsSummary, turnsTiming, webUiPlugin } from '../src/index.ts'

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
      // The web shell is what serves the timeline views, and it is absent: the loop contributes no UI operation at all.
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

it.live('with a web shell loaded, the same loop serves its timeline views from its ui/ folder', () =>
  Effect.gen(function* () {
    const kernel = yield* makeKernelWithBus([threadsPlugin, runsPlugin(), modelsPlugin(), layoutPlugin(), webUiPlugin(agentLoopPlugin({}), NodeServices.layer)])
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
        // Its command palette tabs: Threads and Messages.
        'threads.threads',
        'threads.messages',
        'runs',
        'elsewhere',
        // The runs plugin's row kind, for run rows.
        'runs.run',
        // The models plugin's Settings section (moved from apps/web, round 12 B1).
        'models',
        // The Questions panel and the thread's Questions card (thread-questions, slice 3).
        'questions.questions',
        'questions',
        'agent-loop.view.questions.ask',
        'agent-loop.context-updated',
        'questions.card',
        'turn-summary.footer',
        'turn-summary.tool-meta',
      ],
    )
    // The composer's `/` commands the loop and the threads plugin contribute (DSH's /plan, /compact, /archive).
    assert.sameMembers(
      entries.flatMap(entry => (entry._tag === 'ComposerCommand' ? [entry.id] : [])),
      ['threads.archive', 'threads.fork', 'agent-loop.plan', 'agent-loop.compact'],
    )
    const served = yield* kernel.invoke(uiModule, { plugin: 'agent-loop', path: 'ui/question-card.js' })
    assert.include(served.source, 'question')
  }).pipe(Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.provide(NodeServices.layer)),
)
