import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import type { Message } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import * as Terminal from 'effect/Terminal'
import {
  type Model,
  TuiModel,
  darkTheme,
  Timeline,
  type TimelineRow,
  Text,
  runTui,
  makeFrames,
  makeTestTerminal,
  scratchHome,
  type Seen,
  bootedConnection,
  loadedBoot,
} from '@notrecode/cli-plugin/testing/tui'

await loadedBoot()

/**
 * The two notice rows a thread carries besides its messages: the model change a call recorded, and the turn that failed.
 * `plans/17` MV1 asked for both halves to be shown, not just unit-proven, so the frames below are recorded at 80x24 and
 * 120x40 from one scripted two-model session.
 *
 * The failed turn's row is the run's own reason (`plugins/runs/src/run-control.ts` builds it as
 * `Tag: message — hint`): the row shows the message on its first line and the recovery hint under it, so a person reads
 * what broke and the step that fixes it without opening `runs.get`.
 */

const message = (author: Message['author'], text: string): Message => ({
  id: `m-${author.id}-${text}`,
  thread: 't1',
  seq: 1,
  parts: [{ _tag: 'Text', text }],
  author,
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

const local = { id: 'local', kind: 'human' as const, installation: null }
const agent = { id: 'agent:default', kind: 'agent' as const, installation: null }

/** A thread that answered once, and the outcome of the run that ended last. */
const session = (lastRun: Model['lastRun'], width = 80, height = 24): Model => ({
  ...TuiModel.initial({ width, height, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  selected: 't1',
  messages: [message(local, 'ship it'), message(agent, 'Reading the tree.')],
  lastRun,
})

const lines = (rows: ReadonlyArray<TimelineRow>): ReadonlyArray<string> => rows.map(row => row.spans.map(span => span.text).join(''))

const drawn = (model: Model): ReadonlyArray<string> => lines(Timeline.of(model, model.width, darkTheme).rows)

const widthOf = (row: TimelineRow): number => row.spans.reduce((total, span) => total + Text.width(span.text), 0)

describe('a failed turn in the transcript', () => {
  it.effect('shows the reason’s first line and the recovery hint the failure carries', () =>
    Effect.sync(() => {
      const rows = drawn(session({ state: 'failed', reason: 'AgentLoopFailure: the model call timed out — run notre doctor' }))
      const text = rows.join('\n')
      assert.include(text, 'the model call timed out', 'the reason reads as its own line')
      assert.include(text, 'run notre doctor', 'and the hint a person can act on, not the tag alone')
      assert.isTrue(
        rows.some(row => row.trimStart().startsWith('→ run notre doctor')),
        `the hint is a line of its own; the transcript was:\n${text}`,
      )
    }),
  )

  it.effect('draws only the reason’s first line, the rest of it is not the row', () =>
    Effect.sync(() => {
      const rows = drawn(session({ state: 'failed', reason: 'AgentLoopFailure: the model call timed out — run notre doctor\nat step 3 of run r1' }))
      assert.include(rows.join('\n'), 'run notre doctor')
      assert.notInclude(rows.join('\n'), 'at step 3 of run r1', 'a stack detail never becomes a transcript row')
    }),
  )

  it.effect('wraps a long hint inside the row, never past the frame', () =>
    Effect.sync(() => {
      const hint = 'free space on the disk, then run notre doctor and send the message again once the plugin list is readable'
      const width = 40
      const model = session({ state: 'failed', reason: `ThreadsStorageFailure: the store refused the write — ${hint}` }, width)
      const rows = Timeline.of(model, width, darkTheme).rows
      for (const row of rows) assert.isAtMost(widthOf(row), width, `a row wider than the frame: ${JSON.stringify(lines([row])[0])}`)
      assert.include(lines(rows).join(' ').replace(/\s+/gu, ' '), hint, 'the whole hint is drawn, only wrapped')
    }),
  )

  it.effect('keeps no failure row for a turn that completed', () =>
    Effect.sync(() => {
      const rows = drawn(session({ state: 'completed', reason: null }))
      assert.notInclude(rows.join('\n'), 'failed', 'a finished turn leaves no failure row behind')
    }),
  )
})

describe('the loop’s context reminder in the transcript', () => {
  it.effect('is one quiet line naming what changed, never its <system-reminder> text', () =>
    Effect.sync(() => {
      const reminder: Message = {
        ...message(
          { id: 'agent-loop/context-injection', kind: 'service', installation: null },
          '<system-reminder>\nskill-loaded (release-notes):\nGroup by area.\n</system-reminder>',
        ),
        parts: [
          { _tag: 'Text', text: '<system-reminder>\nskill-loaded (release-notes):\nGroup by area.\n</system-reminder>' },
          {
            _tag: 'Extension',
            kind: 'agent-loop.context-injection',
            data: { agent: 'agent:default', changed: [{ kind: 'skill-loaded', key: 'release-notes', text: 'Group by area.', source: 'skills' }], removed: [] },
          },
        ],
      }
      const model = { ...session(null), messages: [message(local, 'use @skill:release-notes'), reminder, message(agent, 'Grouped.')] }
      const text = drawn(model).join('\n')
      assert.include(text, 'Context updated · skill release-notes')
      assert.notInclude(text, 'system-reminder')
      assert.notInclude(text, 'Group by area.', 'the reminder body is for the agent')
    }),
  )
})

/** Thread ids and durations are minted per run: the snapshots keep the frame's shape, at its own width. */
const clean = (text: string) =>
  text
    .replace(/●/gu, ' ')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, match => '<id>'.padEnd(match.length))
    .replace(/\d+(\.\d+)?\s?(ms|s)\b/gu, match => '<t>'.padEnd(match.length))

/** A frame's text with its soft wraps folded, so a row wider than the pane still reads as one sentence. */
const folded = (seen: Seen) => seen.text.replace(/\s+/gu, ' ')

/**
 * The turn is over and the status line knows it. The line counts runs (`runs.here`) and is read again when one ends, so
 * the first frame after a turn may still say `1 running`.
 */
const settled = (seen: Seen) => seen.model.run === null && seen.model.statusItems.every(item => item.id !== 'runs.here')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/timeline-notice-${name}-${seen.model.width}x${seen.model.height}.txt`))

/**
 * One scripted session on two models: the first answer names `scripted/default`, the second call is rate-limited so the
 * chain answers on `scripted/alt`, and the third call is refused with an `auth` failure nothing fails over, so the turn
 * ends failed with the credentials' hint.
 */
const scene = (width: number, height: number) =>
  Effect.gen(function* () {
    const home = yield* scratchHome({
      plugins: {
        builtin: {
          models: { config: { fallbacks: [['scripted/default', 'scripted/alt']], retry: { retries: 0 } } },
          'agent-loop': { config: { defaultModel: 'scripted/default' } },
        },
      },
    })
    const connection = yield* bootedConnection({
      home,
      project: null,
      capabilities: ['models', 'agent-loop'],
      scripted: [{ text: ['The primary answered.'] }, { fail: 'rate-limited' }, { text: ['The backup answered.'] }, { fail: 'auth' }],
    })
    yield* Effect.addFinalizer(() => connection.close)
    const term = yield* makeTestTerminal({ columns: width, rows: height })
    const frames = yield* makeFrames
    yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
    yield* frames.until(seen => seen.model.connection === 'ready')

    // The first answer records the model the thread started on: one notice row above it.
    yield* term.type('say hi')
    yield* term.press('return')
    const opened = yield* frames.until(seen => settled(seen) && seen.model.messages.some(message => message.author.kind === 'agent'))
    assert.include(
      folded(opened),
      '── Answered on <machine> · scripted/default ──',
      'the first answer’s receipt names the machine (masked) and the model that answered',
    )
    yield* snapshot('model', opened)

    // The next call is rate-limited: the chain answers on the fallback, and the row says old → new.
    yield* term.type('now fail over')
    yield* term.press('return')
    const swapped = yield* frames.until(
      seen => settled(seen) && seen.model.messages.some(message => message.parts.some(part => part._tag === 'Text' && part.text === 'The backup answered.')),
    )
    assert.include(folded(swapped), '── Model scripted/default → scripted/alt (failover:', 'the row says old → new and why')
    assert.include(folded(swapped), 'rate-limited) ──', 'wrapped inside the pane, not cut at its edge')
    yield* snapshot('model-change', swapped)

    // The third call is refused and nothing fails over: the turn ends failed, its reason recorded.
    yield* term.type('and now break')
    yield* term.press('return')
    const failed = yield* frames.until(seen => settled(seen) && seen.model.lastRun?.state === 'failed')
    assert.include(folded(failed), '✗ scripted rejected the credentials (InvalidKey)', 'the row is the reason, without its error tag')
    assert.include(folded(failed), '→ Check the secret the scripted account', 'and the recovery hint the failure carries')
    yield* snapshot('failure', failed)
  })

describe('the timeline notices, recorded at 80x24 and 120x40', () => {
  it.layer(NodeServices.layer)(it => {
    for (const [width, height] of [
      [80, 24],
      [120, 40],
    ] as const)
      it.effect(`draws the model change and the failed turn at ${width}x${height}`, () => scene(width, height).pipe(Effect.scoped), 40_000)
  })
})
