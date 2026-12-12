import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { BoardRow } from '../src/contracts.ts'
import { askRowsOf } from '../src/question-rows.ts'

/**
 * The workstream's half of the Questions list (`docs/research/thread-questions-2026-12-08.md` §8.1, decision 1): an ask
 * reads as a row the questions list can hold, with its stage, the commits and the plan row it names as links, and the
 * missing-link flag only while it is not closed and no commit did it. The list itself, with the workstream loaded, is
 * `plugins/agent-loop/test/questions-asks.test.ts`.
 */

const row = (over: Partial<BoardRow> & Pick<BoardRow, 'id' | 'text' | 'stage' | 'stageText' | 'mark'>): BoardRow => ({
  key: `/dev/notrecode:${over.id}`,
  project: '/dev/notrecode',
  kind: 'ask',
  state: 'open',
  workstream: { id: 'wsasks01', title: 'Asks' },
  plan: null,
  threads: [],
  commits: [],
  questions: [],
  waitingQuestions: [],
  next: null,
  command: null,
  attention: null,
  stalled: null,
  queue: null,
  path: 'plans/work/asks.md',
  line: 9,
  ...over,
  title: over.title ?? over.text,
  note: over.note ?? '',
  label: over.label ?? null,
})

describe('workstream ask rows', () => {
  it.effect('reads an ask as “You asked”, with its stage and its commits and plan as links', () =>
    Effect.sync(() => {
      const [built] = askRowsOf([
        row({
          id: 'ak000001',
          text: 'Show the Questions card on a phone',
          stage: 'built',
          stageText: 'Built · #2 to land',
          mark: 'waiting',
          state: 'built',
          plan: { id: 'pn000001', title: 'Questions' },
          commits: [{ id: '940b0ff3', onTrunk: false, at: null }],
          threads: [{ id: 't-9', title: 'Questions check', at: 1234 }],
        }),
      ])
      assert.strictEqual(built?.id, 'a:ak000001')
      assert.deepStrictEqual([built?.source, built?.direction, built?.directionText], ['ask', 'me-asked', 'You asked'])
      assert.deepStrictEqual([built?.status, built?.detail, built?.mark], ['built', 'Built · #2 to land', 'waiting'])
      assert.deepStrictEqual(
        built?.links.map(link => [link.kind, link.value, link.label]),
        [
          ['plan', 'plans/work/asks.md#pn000001', 'Questions'],
          ['commit', '940b0ff3', 'not on trunk'],
        ],
      )
      assert.deepStrictEqual([built?.followUp, built?.missingWorkLink], [true, false], 'a commit is linked: nothing is flagged')
      assert.deepStrictEqual([built?.path, built?.line, built?.threadId], ['plans/work/asks.md', 9, 't-9'])
      assert.strictEqual(built?.askedAt, 1234, 'the thread link stamps the ask with when it was linked, so the row has an age')
    }),
  )

  it.effect('flags an ask the person owns and no commit did, and never one that is closed or declined', () =>
    Effect.sync(() => {
      const [waiting, landed, closed] = askRowsOf([
        row({
          id: 'ak000001',
          text: 'Close the question once its commit lands',
          stage: 'in-progress',
          stageText: 'In progress',
          mark: 'running',
          state: 'open',
          attention: { action: 'decide', since: null },
        }),
        row({
          id: 'ak000002',
          text: 'Files: reveal in Finder',
          stage: 'landed',
          stageText: 'Landed · needs your close',
          mark: 'done',
          state: 'landed',
          attention: { action: 'close', since: 1 },
        }),
        row({ id: 'ak000003', text: 'Remove the sound', stage: 'closed', stageText: 'Closed', mark: 'idle', state: 'closed-by-owner' }),
      ])
      assert.deepStrictEqual([waiting?.needsPerson, waiting?.missingWorkLink], [true, true])
      assert.deepStrictEqual([landed?.needsPerson, landed?.missingWorkLink], [true, true], 'landed without a proven commit still needs the link')
      assert.deepStrictEqual([closed?.status, closed?.needsPerson, closed?.missingWorkLink], ['closed', false, false])
    }),
  )
})
