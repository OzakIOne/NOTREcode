import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { WorkstreamStale } from '@maocode/workstream'
import type { AskState } from '../src/markdown.ts'
import type { StaleAsk } from '../src/stale.ts'
import { Effect, FileSystem, Path } from 'effect'
import { workstreamAsksStale } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * `workstream.asks.stale` is the one query that says an ask is going stale (WH30): answered or decided and not built
 * after 12 h, built and not landed after 24 h, landed and not closed after 48 h (one nudge, then weekly), and no
 * movement at all after 14 days becomes a proposed `declined` with the reason in words. The agent's context keeps at
 * most 5 changed lines, oldest first, and the person gets at most 3 nudges a day.
 */

const hour = 3_600_000
const day = 24 * hour
const now = Date.UTC(2026, 11, 7, 12, 0, 0)

const ask = (over: Partial<StaleAsk> = {}): StaleAsk => ({
  id: 'aaaa0001',
  text: 'Files: reveal in Finder',
  state: 'open',
  owner: null,
  answer: null,
  revs: [],
  dupe: null,
  ...over,
})

const options = {
  now,
  answeredHours: 12,
  builtHours: 24,
  landedHours: 48,
  expireDays: 14,
  nudgeDays: 7,
  maxAgentLines: 5,
  maxNudges: 3,
}

describe('WorkstreamStale', () => {
  it('stays quiet at 11 h 59 min and flags an answer at 12 h', () => {
    const quiet = WorkstreamStale.compute({
      ...options,
      asks: [ask({ state: 'answered', answer: '#1' })],
      messages: [{ seq: 1, at: now - 12 * hour + 60_000 }],
      revs: [],
    })
    assert.deepStrictEqual(quiet.flags, [])
    const flagged = WorkstreamStale.compute({
      ...options,
      asks: [ask({ state: 'answered', answer: '#1' })],
      messages: [{ seq: 1, at: now - 12 * hour }],
      revs: [],
    })
    assert.deepStrictEqual(
      flagged.flags.map(flag => [flag.id, flag.kind, flag.ageMs]),
      [['aaaa0001', 'answered-not-built', 12 * hour]],
    )
  })

  it('flags a build not landed after 24 h, and a landing at 48 h with a weekly nudge', () => {
    const askOf = (id: string, state: AskState, rev: string) => ask({ id, state, revs: [rev] })
    const view = WorkstreamStale.compute({
      ...options,
      asks: [
        askOf('bbbb0002', 'built', 'c0000001'),
        askOf('cccc0003', 'built', 'c0000002'),
        askOf('dddd0004', 'landed', 'c0000003'),
        askOf('eeee0005', 'landed', 'c0000004'),
      ],
      messages: [],
      revs: [
        { id: 'c0000001', at: now - 25 * hour },
        { id: 'c0000002', at: now - 23 * hour },
        { id: 'c0000003', at: now - 48 * hour },
        { id: 'c0000004', at: now - 10 * day - hour },
      ],
    })
    assert.deepStrictEqual(
      view.flags.map(flag => [flag.id, flag.kind]),
      [
        ['eeee0005', 'landed-not-closed'],
        ['dddd0004', 'landed-not-closed'],
        ['bbbb0002', 'built-not-landed'],
      ],
    )
    assert.deepStrictEqual(
      view.nudges.map(flag => flag.id),
      ['dddd0004'],
      '10 days after landing is between weekly nudges',
    )
    assert.deepStrictEqual(view.expired, [])
  })

  it('caps the agent context at 5 changed lines, oldest first, and shepherds at most 3 nudges', () => {
    const asks = Array.from({ length: 7 }, (_, index) =>
      ask({ id: `ask${String(index).padStart(5, '0')}`, state: 'answered', answer: `#${String(index + 1)}` }),
    )
    const messages = asks.map((each, index) => ({ seq: index + 1, at: now - (2 + index) * day }))
    const view = WorkstreamStale.compute({ ...options, asks, messages, revs: [], since: now - 8 * day })
    assert.strictEqual(view.flags.length, 7)
    assert.deepStrictEqual(
      view.agentLines.map(line => line.since),
      [now - 8 * day, now - 7 * day, now - 6 * day, now - 5 * day, now - 4 * day],
      'the five oldest lines changed since the last turn',
    )
    const landings = Array.from({ length: 5 }, (_, index) =>
      ask({ id: `land${String(index).padStart(4, '0')}`, state: 'landed', revs: [`d000000${String(index)}`] }),
    )
    const landed = WorkstreamStale.compute({
      ...options,
      asks: landings,
      messages: [],
      revs: landings.map((each, index) => ({ id: each.revs[0] ?? '', at: now - 49 * hour - index * hour })),
    })
    assert.strictEqual(landed.nudges.length, 3, 'never more than 3 nudges a day')
  })

  it('proposes declined after 14 days without movement, with the reason in words', () => {
    const view = WorkstreamStale.compute({
      ...options,
      asks: [ask({ state: 'answered', answer: '#1' })],
      messages: [{ seq: 1, at: now - 15 * day }],
      revs: [],
    })
    assert.deepStrictEqual(
      view.expired.map(each => [each.id, each.state]),
      [['aaaa0001', 'declined']],
    )
    assert.match(view.expired[0]?.reason ?? '', /^no movement since \d{4}-\d{2}-\d{2}$/u)
  })

  it('reports the median time from the answer to the person closing an ask', () => {
    const view = WorkstreamStale.compute({
      ...options,
      asks: [ask({ id: 'aaaa0001', state: 'closed-by-owner', answer: '#1' }), ask({ id: 'bbbb0002', state: 'closed-by-owner', answer: '#2' })],
      messages: [
        { seq: 1, at: now - 2 * day },
        { seq: 2, at: now - 4 * day },
      ],
      revs: [],
    })
    assert.strictEqual(view.medianCloseMs, 3 * day)
  })
})

describe('workstream.asks.stale operation', () => {
  it.effect('reads the work files and answers with the same flags the fold computes', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const database = path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db')
      yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
      yield* fs.writeFileString(
        path.join(root, 'plans', 'work', 'asks.md'),
        ['---', 'work: workstream', 'id: ws102030', '---', '# Asks', '', '- [ ] Files: reveal in Finder ^aaaa0001 state:answered answer:#42067'].join('\n'),
      )
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const view = yield* kernel.invoke(workstreamAsksStale, {
          root,
          now,
          messages: [{ seq: 42067, at: now - 13 * hour }],
        })
        assert.deepStrictEqual(
          view.flags.map(flag => [flag.id, flag.kind, flag.ageMs]),
          [['aaaa0001', 'answered-not-built', 13 * hour]],
        )
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
