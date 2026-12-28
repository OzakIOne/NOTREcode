import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ModelRequest } from '@notrecode/models/contracts'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Option, type Scope, Schema } from 'effect'
import { CompactionMarker, partKinds } from '../src/history.ts'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

/** Every test here boots the runtime profile on a temp home, as `compaction.test.ts` does: the budget covers that boot. */
const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 10_000)

const say = (threadId: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] }))

const compaction = { contextWindow: 1_000, threshold: 0.5, keepRecentTurns: 1, pruneMinChars: 200 }
const summarizer = { model: 'scripted/summarizer', contextWindows: { 'scripted/summarizer': 1_000_000 } }

const decodeMarker = Schema.decodeUnknownOption(CompactionMarker)

/** The working summary the scripted summarizer writes: what the agent continues from, unchanged by the notes. */
const working = 'The first turn asked for a long thing and the agent answered once; the goal holds.'

/** The notes it writes under the separator, for the reader at the marker (`plans/work/thread-notes-layout.md`). */
const notes = [
  '## Topics',
  '- The first turn asked for a long thing. [#1]',
  '- The agent answered once.',
  '## Decisions',
  '- Nothing was decided yet. [#2]',
  '## Follow-ups',
].join('\n')

const answer = `${working}\n\n--- notes ---\n\n${notes}`

/**
 * A compaction answers twice over (`plans/work/thread-notes-layout.md`): the working summary the agent continues from, and
 * the notes a person reads at the marker, which the marker keeps as data every channel reads. Both come from the one model
 * call the head already cost: no second call, and the notes never enter a prompt.
 */
describe('a compaction’s summary', () => {
  live('keeps the notes the summarizer wrote as sections, each point with the message it came from', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const summaryRequests: Array<ModelRequest> = []
      const first = `FIRST-TURN ${'a'.repeat(2_400)}`
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model, tools: [] }], compaction: { ...compaction, ...summarizer } },
          turns: [
            { text: ['answer one'] },
            request => {
              summaryRequests.push(request)
              return { text: [answer] }
            },
            { text: ['answer two'] },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'long' })
          yield* say(thread.id, first)
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')
          yield* say(thread.id, 'second question')
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')

          // Each message a point can be about is labelled with its seq, so the point can name it back.
          const asked = summaryRequests[0]?.messages[0]
          const transcript = asked?.role === 'user' ? asked.content : ''
          assert.include(transcript, '[#1] User: FIRST-TURN')
          assert.include(transcript, '[#2] Assistant: answer one')
          assert.include(transcript, '--- notes ---')

          const stored = yield* kernel.invoke(messagesList, { thread: thread.id })
          const marker = stored.messages
            .flatMap(message => message.parts.map(part => ({ seq: message.seq, part })))
            .find(carried => carried.part._tag === 'Extension' && carried.part.kind === partKinds.compaction)
          assert.isDefined(marker, 'the compaction posted its marker')
          const data = marker?.part._tag === 'Extension' ? Option.getOrUndefined(decodeMarker(marker.part.data)) : undefined
          // The notes are the second part of the answer, and the section with no point is left out rather than drawn empty.
          assert.deepStrictEqual(data?.sections, [
            {
              title: 'topics',
              points: [
                { text: 'The first turn asked for a long thing.', seq: 1 },
                { text: 'The agent answered once.', seq: null },
              ],
            },
            { title: 'decisions', points: [{ text: 'Nothing was decided yet.', seq: 2 }] },
          ])
          assert.strictEqual(data?.sections?.length, 2)
          // The summary the prompt sends is the first part alone: the notes cost the agent nothing.
          assert.strictEqual(data?.summary, working)
        }),
      )
    }),
  )

  live('sends the working summary on and neither the notes nor a citation into any later prompt', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const later: Array<ModelRequest> = []
      const first = `FIRST-TURN ${'a'.repeat(2_400)}`
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model, tools: [] }], compaction: { ...compaction, ...summarizer } },
          turns: [
            { text: ['answer one'] },
            () => ({ text: [answer] }),
            request => {
              later.push(request)
              return { text: ['answer two'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'long' })
          yield* say(thread.id, first)
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')
          yield* say(thread.id, 'second question')
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')

          // The turn after the compaction sends what it always sent: the working summary, no notes, no seq labels.
          const prompt = JSON.stringify(later[0]?.messages ?? [])
          assert.include(prompt, working)
          assert.notInclude(prompt, '--- notes ---')
          assert.notInclude(prompt, '[#1]')
          assert.notInclude(prompt, '## Topics')
        }),
      )
    }),
  )
})
