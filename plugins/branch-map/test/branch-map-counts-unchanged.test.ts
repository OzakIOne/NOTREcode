import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { vcsLog } from '@notrecode/workspace/contracts'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Tracer } from 'effect'
import { TestClock } from 'effect/testing'
import { branchMapCounts } from '../src/contracts.ts'
import { branchMapPlugin } from '../src/index.ts'

/**
 * The card reads the counts every 30 s, after each tool call and after each watched change, so most of its reads find the
 * numbers where the last one left them. How often that happens is measured where it lands: on the read's own span, which
 * says `sameAsBefore`. This fixture stands in for `vcs.log` — one repository whose revisions the test moves between reads —
 * and loads no `workspaces.get`, so the folder the read names is the key it is remembered under.
 */

const hour = 3_600_000
const now = 400 * hour
/** The 30 s a count answers from the last read: one second past it, the read behind that answer runs. */
const stale = 31_000

type LogOutput = typeof vcsLog.output.Type
type Revision = LogOutput['revisions'][number]

const graph = { lane: 0, color: 0, laneCount: 1, incoming: [], passing: [], outgoing: [] }

const revision = (commitId: string, parent: string, hours: number, fields: Partial<Revision> = {}): Revision => ({
  changeId: `change-${commitId}`,
  shortId: commitId.slice(0, 4),
  uniquePrefix: commitId.slice(0, 2),
  commitId,
  description: `feat: ${commitId}`,
  empty: false,
  author: 'agent',
  timestamp: hours * hour,
  parents: [parent],
  bookmarks: [],
  tags: [],
  workspaces: [],
  workingCopy: false,
  conflict: false,
  immutable: false,
  graph,
  ...fields,
})

const trunk = revision('aa01', 'root', 300, { immutable: true, bookmarks: [{ name: 'main', remote: null }] })
const branch = (commitId: string, thread: string) => revision(commitId, 'aa01', 390, { workspaces: [{ name: `thread-${thread}`, label: thread, thread }] })

/** What `vcs.log` answers: the listed revisions for the map's own read, nothing for the ranges it asks about. */
const log = (revisions: ReadonlyArray<Revision>, input: typeof vcsLog.input.Type): LogOutput => ({
  root: '/repo',
  vcs: 'jj',
  revset: input.revset ?? 'work',
  truncated: false,
  landmarks: [{ id: 'trunk', label: 'main', changeId: 'change-aa01' }],
  checkout: { kind: 'root', name: 'default', repository: '/repo' },
  workspaceRemoved: null,
  revisions: input.revset === undefined ? [...revisions] : [],
})

/** The repository's one read, answered from the revisions the test holds at the time of the call. */
const ownersPlugin = (options: { readonly revisions: () => ReadonlyArray<Revision> }) =>
  definePlugin({
    id: 'branch-map-counts-unchanged-owners',
    version: '1.0.0',
    operations: [vcsLog],
    setup: Effect.sync(() => [whenLoaded(contribute(vcsLog).impl({ name: 'fixture', run: input => Effect.sync(() => log(options.revisions(), input)) }))]),
  })

describe('branchMap.counts', () => {
  // 2026-12-28: an open thread read the counts of every card each 30 s, after each tool call and each watched change,
  // and how often nothing had changed was counted nowhere, so what those reads cost could not be measured.
  it.effect('says on its span whether the numbers moved since the last answer of that repository', () =>
    Effect.gen(function* () {
      let held = [trunk, branch('ab01', 't-one'), branch('ac01', 't-two')]
      const spans: Array<Tracer.NativeSpan> = []
      const tracer = Tracer.make({
        span: options => {
          const span = new Tracer.NativeSpan(options)
          if (options.name === 'branch-map counts') spans.push(span)
          return span
        },
      })
      yield* TestClock.setTime(now)
      const kernel = yield* makeKernel([ownersPlugin({ revisions: () => held }), branchMapPlugin()])
      const read = kernel.invoke(branchMapCounts, { root: '/repo' }).pipe(Effect.provideService(Tracer.Tracer, tracer))
      /** What each read said about the numbers, in the order the card made them. */
      const said = () => spans.map(span => span.attributes.get('sameAsBefore'))

      const first = yield* read
      assert.strictEqual(first.parked, 2)
      // The first read of a repository compares with nothing: its numbers are new, never "where they were".
      assert.deepStrictEqual(said(), [false])

      // Within the 30 s the counts answer from the last read: the card's read again, and nothing moved.
      const again = yield* read
      assert.deepStrictEqual(again, first, 'the card read the same answer again')
      assert.deepStrictEqual(said(), [false, true], 'the numbers are where the last answer left them')

      held = [...held, branch('ad01', 't-three')]
      yield* TestClock.adjust(stale)
      // Past those 30 s the read behind the answer runs: the card keeps the last numbers until the new ones arrive.
      const moved = yield* read.pipe(Effect.repeat({ until: counts => counts.parked === 3, times: 1_000 }))
      assert.strictEqual(moved.readAt, now + stale, 'a read of the repository saw the third branch')
      assert.strictEqual(moved.parked, 3, 'the measure changes nothing of what the read answers')
      assert.strictEqual(said().at(-1), false, 'the read that found the third branch says its numbers moved')
      assert.isTrue(
        said()
          .slice(1, -1)
          .every(mark => mark === true),
        'every answer that repeated the last numbers said so, the counts answering while the next read runs',
      )
      assert.notInclude(said(), undefined, 'every read of the counts says whether its numbers moved')
    }),
  )
})
