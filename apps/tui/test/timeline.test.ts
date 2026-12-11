import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@maocode/threads/contracts'
import { TuiModel, type Model } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { emptyLive, type Item, Timeline, timelineItems, type TimelineInput } from '../src/app/timeline.ts'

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

const librarian = { id: 'agent:librarian', kind: 'agent' as const, installation: null }
const local = { id: 'local', kind: 'human' as const, installation: null }

const items = (names?: ReadonlyMap<string, string>): TimelineInput => {
  const base: TimelineInput = {
    messages: [message(librarian, 'Reading.'), message(local, 'Go on.')],
    live: emptyLive,
    toolStatus: {},
    me: 'web-dev',
    busy: false,
    steers: {},
  }
  return names === undefined ? base : { ...base, names }
}

const authorOf = (item: Item | undefined) => (item?._tag === 'Prose' ? item.author : undefined)

describe('tui timeline display names', () => {
  it('prints the participant id it always printed when no name map is given', () => {
    assert.strictEqual(authorOf(timelineItems(items())[0]), 'librarian', '`agent:` is stripped, as before the participants plugin existed')
  })

  it('prints a resolved display name, and changes no row when the name equals its label', () => {
    assert.strictEqual(authorOf(timelineItems(items(new Map([['agent:librarian', 'Librarian']])))[0]), 'Librarian')
    assert.strictEqual(authorOf(timelineItems(items(new Map([['agent:librarian', 'librarian']])))[0]), 'librarian')
  })
})

describe('tui timeline model changes', () => {
  it('draws a model change as a notice row, old → new with the reason', () => {
    const changed: Message = {
      ...message(librarian, 'Done.'),
      parts: [
        {
          _tag: 'Extension',
          kind: 'agent.model',
          data: {
            from: { model: 'scripted/default', provider: 'scripted', effort: null },
            to: { model: 'scripted/fast', provider: 'scripted', effort: null },
            reason: 'selected',
            by: 'local',
            detail: null,
            runId: 'r1',
          },
        },
        { _tag: 'Text', text: 'Done.' },
      ],
    }
    const rows = timelineItems({ ...items(), messages: [changed] })
    assert.deepStrictEqual(rows[0], { _tag: 'Notice', key: `${changed.id}:0`, text: 'Model scripted/default → scripted/fast (selected)' })
  })

  it('draws a silent remote turn as a notice row that names the worker and the next step', () => {
    const stalled: Message = {
      ...message(librarian, 'stall'),
      parts: [{ _tag: 'Extension', kind: 'agent.remote-stall', data: { runId: 'r1', workerId: 'cachyos', silentForMs: 61_200 } }],
    }
    const rows = timelineItems({ ...items(), messages: [stalled] })
    assert.deepStrictEqual(rows[0], {
      _tag: 'Notice',
      key: `${stalled.id}:0`,
      text: 'No output from cachyos for 1m 1s: its CLI may be waiting on something, or the link to cachyos stalled. Check the worker with `mao fleet workers`, or stop the turn.',
    })
  })

  // Lead decision 2026-12-06: the web's first-answer receipt, in the TUI too.
  it('draws the first answer’s receipt under the answer: the machine, the account and the model that handled it', () => {
    const first: Message = {
      ...message(librarian, 'Hello.'),
      parts: [
        {
          _tag: 'Extension',
          kind: 'agent.model',
          data: {
            from: null,
            to: { model: 'claude/opus', provider: 'claude', effort: null },
            reason: 'initial',
            by: 'local',
            detail: null,
            runId: 'r1',
            via: { machine: 'studio', account: 'work' },
          },
        },
        { _tag: 'Text', text: 'Hello.' },
      ],
    }
    const rows = timelineItems({ ...items(), messages: [first] })
    assert.deepStrictEqual(
      rows.map(row => row._tag),
      ['Prose', 'Notice'],
    )
    assert.deepStrictEqual(rows[1], { _tag: 'Notice', key: `${first.id}:receipt`, text: 'Answered on studio · work · claude/opus' })
  })
})

/** A thread of `count` messages in a model, the shape a long session leaves behind. */
const thread = (count: number): Model => ({
  ...TuiModel.initial({ width: 120, height: 40, channel: 'local' }),
  connection: 'ready',
  me: 'web-dev',
  selected: 't1',
  messages: Array.from({ length: count }, (_, index) => {
    const author = index % 8 === 0 ? local : librarian
    return { ...message(author, `step ${index} of the run`), id: `m-${index}`, seq: index }
  }),
  live: { runId: 'run-1', step: 1, text: '', calls: [] },
})

describe('a long transcript drawn while a reply streams', () => {
  it('reuses the rows it already built when only the streaming tail changed', () => {
    const before = thread(200)
    const drawn = Timeline.of(before, 98, darkTheme)
    const streamed = Timeline.of({ ...before, live: { ...before.live, text: 'one more word ' } }, 98, darkTheme)
    assert.isAbove(drawn.rows.length, 200, 'the setup really is a transcript')
    assert.strictEqual(streamed.rows[0], drawn.rows[0], 'the first row is the same row, not a copy of the same content')
    assert.strictEqual(streamed.blocks[0]?.rows, drawn.blocks[0]?.rows, 'an unchanged item keeps the rows it wrapped to')
  })

  it('builds new rows for the same thread at another width', () => {
    const model = thread(20)
    const wide = Timeline.of(model, 98, darkTheme)
    const narrow = Timeline.of(model, 40, darkTheme)
    assert.notStrictEqual(narrow.blocks[0]?.rows, wide.blocks[0]?.rows)
  })
})
