import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { bootedConnection, frameMatching, loadedBoot, makeFrames, makeTestTerminal, runTui, scratchHome, settledFrame } from '@notrecode/cli-plugin/testing/tui'
import { runCliIn } from '@notrecode/cli-testing'
import { recordOutput } from '@notrecode/cli-testing/recording'
import { scratch } from '@notrecode/cli-testing/scratch'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import * as Terminal from 'effect/Terminal'
import { SubagentQuestions } from '../src/subagent-question.ts'

/**
 * What a subagent asks its parent, where there is no page to draw its card: the terminal UI's transcript, at 80x24 and
 * 120x40, and the history `notre repl --resume` prints. Both read the stored message, and say who asks, each question and
 * its choices; the ids and instructions the agent's text holds stay out.
 */

await loadedBoot()

const asked = {
  threadId: 't-tabs',
  threadTitle: 'Close a tab',
  questions: [
    {
      id: 'q-7f3a',
      question: 'Which shortcut closes a tab?',
      options: [{ label: 'Cmd+W', recommended: true, description: 'as browsers do' }, { label: 'Alt+W' }],
    },
    { id: 'q-7f3b', question: 'Does Shift bring it back?', options: [] },
  ],
} as const

/** The message as the server stores it (`tellParent`): the facts a screen draws, and the text the agent reads. */
const parts = [
  { _tag: 'Extension' as const, kind: SubagentQuestions.partKind, data: asked },
  { _tag: 'Text' as const, text: SubagentQuestions.text(asked, 240) },
]

const said = ['Close a tab asks:', 'Which shortcut closes a tab?', '- Cmd+W (recommended)', '- Alt+W', 'Does Shift bring it back?']

describe('what a subagent asks its parent, in a terminal', () => {
  for (const [columns, rows] of [
    [80, 24],
    [120, 40],
  ] as const)
    it.live(
      `the transcript says who asks and the choices at ${columns}x${rows}`,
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
            frame => frame.model.selected === thread.id && frame.text.includes('bring it back'),
            'the transcript with the question',
          )
          const words = seen.text.replace(/\s+/gu, ' ')
          assert.include(words, 'Close a tab asks:')
          assert.notInclude(words, 'q-7f3')
          assert.notInclude(words, 'answerSubagent')
          yield* Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/timeline-subagent-question-${columns}x${rows}.txt`))
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      40_000,
    )

  it.live(
    'a resumed REPL prints who asks, each question and its choices',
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
          name: 'subagent-question-resume',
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
