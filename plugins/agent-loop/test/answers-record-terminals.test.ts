import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { bootedConnection, frameMatching, loadedBoot, makeFrames, makeTestTerminal, runTui, scratchHome, settledFrame } from '@notrecode/cli-plugin/testing/tui'
import { runCliIn } from '@notrecode/cli-testing'
import { recordOutput } from '@notrecode/cli-testing/recording'
import { scratch } from '@notrecode/cli-testing/scratch'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import * as Terminal from 'effect/Terminal'
import { type GivenAnswer, QuestionAnswers } from '../src/question-answers.ts'

/**
 * The answers a person gave, where there is no page to draw their record: the terminal UI's transcript, at 80x24 and
 * 120x40, and the history `notre repl --resume` prints. Both read the stored message, and say each question and what was
 * answered; the ids the agent's text names stay out.
 */

await loadedBoot()

const answers: readonly [GivenAnswer, ...ReadonlyArray<GivenAnswer>] = [
  { questionId: 'q-7f3a', question: 'Which database do we keep?', selected: ['Postgres'], custom: 'already in production', how: 'answered' },
  { questionId: 'q-7f3b', question: 'Do we ship on Friday?', selected: ['Wait for Monday'], custom: null, how: 'late' },
  { questionId: 'q-7f3c', question: 'Should the old export stay?', selected: [], custom: null, how: 'answered' },
]

/** The message as the server stores it (`questions.answerMany`): the text the agent reads, and the part a screen draws. */
const parts = [
  { _tag: 'Text' as const, text: QuestionAnswers.text(answers) },
  { _tag: 'Extension' as const, kind: QuestionAnswers.partKind, data: { answers } },
]

const said = [
  'Which database do we keep? → Postgres, “already in production”',
  'Do we ship on Friday? → Wait for Monday',
  'Should the old export stay? → skipped it',
]

describe('answers sent together, in a terminal', () => {
  for (const [columns, rows] of [
    [80, 24],
    [120, 40],
  ] as const)
    it.live(
      `the transcript says each question and its answer at ${columns}x${rows}`,
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const connection = yield* bootedConnection({ home, project: null, capabilities: ['models', 'agent-loop'], scripted: [] })
          yield* Effect.addFinalizer(() => connection.close)
          const thread = yield* connection.invoke(threadsCreate, { title: 'Release plan' })
          yield* connection.invoke(messagesSend, { thread: thread.id, parts })
          const term = yield* makeTestTerminal({ columns, rows })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
          yield* frameMatching(frames, frame => frame.model.connection === 'ready' && frame.text.includes('Release plan'), 'the thread in the sidebar')
          yield* term.press('shift+tab', 'shift+tab', 'return')
          const seen = yield* settledFrame(
            frames,
            frame => frame.model.selected === thread.id && frame.text.includes('skipped it'),
            'the transcript with the answers',
          )
          const words = seen.text.replace(/\s+/gu, ' ')
          assert.include(words, 'Do we ship on Friday? → Wait for Monday')
          assert.notInclude(words, 'q-7f3')
          assert.notInclude(words, '[answer]')
          yield* Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/timeline-answers-${columns}x${rows}.txt`))
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      40_000,
    )

  it.live(
    'a resumed REPL prints each question and its answer',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const notre = (args: ReadonlyArray<string>, lines: ReadonlyArray<string> = []) => runCliIn({ home: dirs.home, project: dirs.project, args, lines })
        const created = yield* notre(['threads', 'new', 'Release plan'])
        const thread = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u.exec(created.stdout)?.[0] ?? ''
        assert.notStrictEqual(thread, '', created.output)
        const sent = yield* notre(['ops', 'run', 'messages.send', JSON.stringify({ thread, parts }), '--json'])
        assert.isTrue(sent.success, sent.output)

        const resumed = yield* notre(['repl', '--resume', thread], ['/exit'])
        assert.isTrue(resumed.success, resumed.output)
        assert.include(resumed.stdout, `human: ${said.join('\n')}`)
        assert.notInclude(resumed.output, 'q-7f3')
        yield* recordOutput({
          directory: 'plugins/agent-loop/artifacts',
          name: 'answers-record-resume',
          command: "notre repl --resume <id>  # then: '/exit'",
          text: resumed.output,
          replace: [
            [thread, '<id>'],
            [thread.slice(0, 8), '<id8>'],
            [dirs.home, '<home>'],
            [dirs.project, '<project>'],
          ],
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Three commands, each booting the CLI runtime in-process.
    60_000,
  )
})
