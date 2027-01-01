import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet } from '@notrecode/runs'
import type { ModelRequest } from '@notrecode/models/contracts'
import { messagesList, messagesSend, threadsCreate, threadsList } from '@notrecode/threads/contracts'
import { Effect, type Scope } from 'effect'
import { Conversation } from '../src/history.ts'
import { agentCompactAndContinue, agentStartNewThread } from '../src/contracts.ts'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 20_000)

const say = (thread: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }))

/** An agent's earlier answer, so the thread has a turn boundary a compaction can cut at. */
const seedAnswer = (thread: string, correlationId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel
      .invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'old answer' }] })
      .pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread: thread }, correlationId })),
  )

describe('model failures keep context and recover', () => {
  live('text streamed before a non-interrupt failure is kept in the thread marked interrupted', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model, tools: [] }] },
          turns: [{ text: ['partial before failing '], failAfterParts: 'auth' }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'partial failure' })
          yield* say(thread.id, 'answer me')
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'failed')
          const messages = (yield* kernel.invoke(messagesList, { thread: thread.id })).messages
          const partial = messages.find(message => message.parts.some(part => part._tag === 'Text' && part.text === 'partial before failing '))
          assert.isDefined(partial, 'the streamed text is stored even though the call failed')
          assert.strictEqual(Conversation.stepOf(partial)?.interrupted, true, 'the stored step is marked interrupted')
          assert.include((yield* kernel.invoke(runsGet, { runId: run.runId })).reason ?? '', 'rejected the credentials')
        }),
      )
    }),
  )

  live('a context-length rejection compacts once and retries the model step', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const summaryRequests: Array<ModelRequest> = []
      const answered: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: {
            agents: [{ id: 'default', model, tools: [] }],
            compaction: { contextWindow: 1_000_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 100_000 },
          },
          turns: [
            { fail: 'context-length' },
            request => {
              summaryRequests.push(request)
              return { text: ['SUMMARY'] }
            },
            request => {
              answered.push(request)
              return { text: ['final answer'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'too long' })
          yield* say(thread.id, 'first question')
          yield* kernel
            .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'old answer' }] })
            .pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread: thread.id }, correlationId: 'seed-answer' }))
          yield* say(thread.id, 'second question')

          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'completed')
          assert.lengthOf(summaryRequests, 1, 'the context-length error triggered one compaction')
          const summarized = summaryRequests[0]?.messages[0]
          assert.include(summarized?.role === 'user' ? summarized.content : '', 'first question')
          assert.lengthOf(answered, 1, 'the step was retried once')
          const messages = (yield* kernel.invoke(messagesList, { thread: thread.id })).messages
          assert.isTrue(messages.some(message => message.parts.some(part => part._tag === 'Text' && part.text === 'final answer')))
        }),
      )
    }),
  )
  live('a second context-length rejection fails the run with Compact and continue', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: {
            agents: [{ id: 'default', model, tools: [] }],
            compaction: { contextWindow: 1_000_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 100_000 },
          },
          turns: [{ fail: 'context-length' }, { text: ['SUMMARY'] }, { fail: 'context-length' }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'still too long' })
          yield* say(thread.id, 'first question')
          yield* kernel
            .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'old answer' }] })
            .pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread: thread.id }, correlationId: 'seed-answer-1' }))
          yield* say(thread.id, 'second question')
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'failed')
          const summary = yield* kernel.invoke(runsGet, { runId: run.runId })
          assert.strictEqual(summary.action?.label, 'Compact and continue')
          assert.strictEqual(summary.action?.operation, agentCompactAndContinue.id)
        }),
      )
    }),
  )

  live('Compact and continue compacts the thread and runs the failed run again', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: {
            agents: [{ id: 'default', model, tools: [] }],
            compaction: { contextWindow: 1_000_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 100_000 },
          },
          turns: [{ fail: 'context-length' }, { text: ['SUMMARY'] }, { fail: 'context-length' }, { text: ['SUMMARY AGAIN'] }, { text: ['final answer'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'compact and continue' })
          yield* say(thread.id, 'first question')
          yield* seedAnswer(thread.id, 'seed-answer-2')
          yield* say(thread.id, 'second question')
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'failed')
          // The automatic compaction already summarized everything before the recent turn: new turns give the forced one something to shorten.
          yield* seedAnswer(thread.id, 'seed-answer-3')
          yield* say(thread.id, 'third question')
          const result = yield* kernel.invoke(agentCompactAndContinue, { runId: run.runId })
          assert.strictEqual(result.compacted, true)
          const resumed = yield* kernel.invoke(runsGet, { runId: run.runId })
          assert.strictEqual(resumed.state, 'completed')
          const messages = (yield* kernel.invoke(messagesList, { thread: thread.id })).messages
          assert.isTrue(messages.some(message => message.parts.some(part => part._tag === 'Text' && part.text === 'final answer')))
        }),
      )
    }),
  )

  live('Compact and continue with nothing earlier to summarize fails with a next step and does not run again', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: {
            agents: [{ id: 'default', model, tools: [] }],
            compaction: { contextWindow: 1_000_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 100_000 },
          },
          turns: [{ fail: 'context-length' }, { fail: 'context-length' }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'nothing earlier' })
          yield* say(thread.id, 'only question')
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'failed')
          const failure = yield* kernel.invoke(agentCompactAndContinue, { runId: run.runId }).pipe(Effect.flip)
          assert.strictEqual(failure._tag, 'AgentLoopFailure')
          assert.include(failure.hint, 'Start a new thread')
          const after = yield* kernel.invoke(runsGet, { runId: run.runId })
          assert.strictEqual(after.state, 'failed')
        }),
      )
    }),
  )

  live('two presses on one failed attempt compact once: the second finds the run no longer failed', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: {
            agents: [{ id: 'default', model, tools: [] }],
            compaction: { contextWindow: 1_000_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 100_000 },
          },
          turns: [{ fail: 'context-length' }, { text: ['SUMMARY'] }, { fail: 'context-length' }, { text: ['SUMMARY AGAIN'] }, { text: ['final answer'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'double press' })
          const markers = () =>
            kernel
              .invoke(messagesList, { thread: thread.id })
              .pipe(Effect.map(list => list.messages.filter(message => Conversation.markerOf(message) !== undefined).length))
          yield* say(thread.id, 'first question')
          yield* seedAnswer(thread.id, 'seed-answer-2')
          yield* say(thread.id, 'second question')
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'failed')
          yield* seedAnswer(thread.id, 'seed-answer-3')
          yield* say(thread.id, 'third question')
          const first = yield* kernel.invoke(agentCompactAndContinue, { runId: run.runId })
          assert.strictEqual(first.compacted, true)
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: run.runId })).state, 'completed')
          const afterFirst = yield* markers()
          // The second press of the same attempt arrives after its retry wrote the run: it must not compact again.
          const second = yield* kernel.invoke(agentCompactAndContinue, { runId: run.runId }).pipe(Effect.result)
          assert.strictEqual(second._tag, 'Success', 'a press on a run that is no longer failed is not an error')
          assert.strictEqual(yield* markers(), afterFirst, 'the second press added no compaction of its own')
        }),
      )
    }),
  )

  live('a second Compact and continue on a second refusal compacts again or says nothing is left', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: {
            agents: [{ id: 'default', model, tools: [] }],
            compaction: { contextWindow: 1_000_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 100_000 },
          },
          turns: [
            { fail: 'context-length' },
            { text: ['SUMMARY'] },
            { fail: 'context-length' },
            { text: ['SUMMARY TWO'] },
            { fail: 'context-length' },
            { fail: 'context-length' },
            { text: ['SUMMARY THREE'] },
            { text: ['final answer'] },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'second press' })
          const markers = () =>
            kernel
              .invoke(messagesList, { thread: thread.id })
              .pipe(Effect.map(list => list.messages.filter(message => Conversation.markerOf(message) !== undefined).length))
          yield* say(thread.id, 'first question')
          yield* seedAnswer(thread.id, 'seed-answer-a')
          yield* say(thread.id, 'second question')
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'failed')
          yield* seedAnswer(thread.id, 'seed-answer-b')
          yield* say(thread.id, 'third question')
          const first = yield* kernel.invoke(agentCompactAndContinue, { runId: run.runId })
          assert.strictEqual(first.compacted, true)
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: run.runId })).state, 'failed', 'the retry met the same refusal again')
          const markersAfterFirst = yield* markers()
          yield* seedAnswer(thread.id, 'seed-answer-c')
          yield* say(thread.id, 'fourth question')
          const second = yield* kernel.invoke(agentCompactAndContinue, { runId: run.runId }).pipe(Effect.result)
          if (second._tag === 'Failure') {
            assert.include(second.failure.message, 'Nothing earlier')
          } else {
            assert.strictEqual(second.success.compacted, true)
            assert.isAbove(yield* markers(), markersAfterFirst, 'the second press adds a compaction of its own, not the first one again')
          }
        }),
      )
    }),
  )

  live('a fixed prompt too long on its own fails with Start a new thread, not a compaction', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: {
            agents: [{ id: 'default', model, tools: [], systemPrompt: 'word '.repeat(4_000) }],
            compaction: { contextWindow: 1_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 100_000 },
          },
          turns: [],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'fixed prompt too long' })
          yield* say(thread.id, 'a question')
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'failed')
          const summary = yield* kernel.invoke(runsGet, { runId: run.runId })
          assert.strictEqual(summary.action?.label, 'Start a new thread')
          assert.strictEqual(summary.action?.operation, 'agent.startNewThread')
        }),
      )
    }),
  )

  live('Start a new thread twice on one failed run makes one thread and returns it both times', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: {
            agents: [{ id: 'default', model, tools: [], systemPrompt: 'word '.repeat(4_000) }],
            compaction: { contextWindow: 1_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 100_000 },
          },
          turns: [],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'fixed prompt too long twice' })
          yield* say(thread.id, 'a question')
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'failed')
          const count = Effect.map(kernel.invoke(threadsList, { includeArchived: true, localOnly: true, limit: 200 }), page => page.threads.length)
          const before = yield* count
          const first = yield* kernel.invoke(agentStartNewThread, { runId: run.runId })
          const second = yield* kernel.invoke(agentStartNewThread, { runId: run.runId })
          assert.strictEqual(second.threadId, first.threadId, 'the second press returns the thread the first made')
          assert.strictEqual(yield* count, before + 1, 'exactly one new thread exists after two presses')
        }),
      )
    }),
  )
})
