import { HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents, IslandInstance, IslandParams } from '@notrecode/web-plugin'
import { FocusedThread } from '@notrecode/web-plugin/focused-thread'
import { ScopedProject } from '@notrecode/web-plugin/scoped-project'
import { Effect, Layer } from 'effect'
import type { PullRequestRow } from '../../src/repository-pull-request-contracts.ts'
import type { VcsKind, VcsRevision } from '../../src/vcs-contracts.ts'
import { layoutGraph } from '../../src/vcs-graph.ts'
import { LoadLastFetch, LoadLog, LoadLogPullRequests, LoadRoots, ReadOpening, VcsHistoryMessage, VcsHistoryNoDeps } from '../../src/ui/vcs-history.ts'

/**
 * A project page's History tab pins its repository from the `project` slot param: the panel opens on that root, hides
 * its repository picker and ignores the page's project scope as it changes. The tab also says when the repository last
 * fetched and names the pull request a revision belongs to.
 */

const root = '/work/potager'
const now = 1_800_000_000_000
const minute = 60_000
const read = { revset: '', hideEmpty: true, hideLanded: true, limit: 200 }

const rowOf = (fields: Partial<PullRequestRow> & Pick<PullRequestRow, 'number' | 'state'>): PullRequestRow => ({
  title: `Pull request ${fields.number}`,
  url: `https://github.com/example/potager/pull/${fields.number}`,
  draft: false,
  author: 'Claude Work',
  head: 'cart-tax',
  base: 'main',
  headCommit: 'c-head',
  mergeCommit: null,
  additions: 22,
  deletions: 4,
  checks: 'passing',
  failingChecks: [],
  reviewDecision: null,
  updatedAt: now - 4 * minute,
  mergedAt: null,
  ...fields,
})

const logOf = (vcs: VcsKind = 'jj', mergeCommit = 'c-merge') => {
  const unplaced: ReadonlyArray<Omit<VcsRevision, 'graph'>> = [
    {
      changeId: 'mmmmmmmm',
      shortId: 'mmmm',
      uniquePrefix: 'm',
      commitId: mergeCommit,
      parents: ['c-main'],
      description: 'Count tax once in the cart',
      empty: false,
      author: 'Claude Work',
      timestamp: now - 4 * minute,
      bookmarks: [],
      tags: [],
      workspaces: [],
      workingCopy: false,
      conflict: false,
      immutable: false,
    },
  ]
  const rows = layoutGraph(unplaced.map(entry => ({ commitId: entry.commitId, parents: entry.parents, bookmarks: [] })))
  return {
    root,
    vcs,
    revset: '',
    truncated: false,
    landedHidden: 0,
    workspaceRemoved: null,
    landmarks: [],
    checkout: { kind: 'root' as const, name: 'potager', repository: root },
    revisions: rows.flatMap(row => {
      const entry = unplaced.find(each => each.commitId === row.commitId)
      return entry === undefined ? [] : [{ ...entry, graph: row.graph }]
    }),
  }
}

const pinned = VcsHistoryMessage.Opened({ revision: '', thread: '', pick: root, query: '', landed: '', avatars: '', focused: '', pinned: true })

interface OpenedFields {
  readonly fetch?: { readonly ok: true; readonly at: number | null } | { readonly ok: false }
  readonly pullRequests?: { readonly ok: true; readonly rows: ReadonlyArray<PullRequestRow> } | { readonly ok: false }
  readonly mergeCommit?: string
}

const loadedPinned = (fields: OpenedFields = {}) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(VcsHistoryNoDeps, {})
    s.expectExact(ReadOpening.make(), LoadRoots.make())
    s.resolve(ReadOpening, pinned)
    s.expectHas(LoadLog.make({ root, thread: '', ...read }))
    s.resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj', fields.mergeCommit), now })).emitted(IslandEvents.TitleChanged({ title: '' }))

    return s
  })

const settleExtras = (s: Effect.Success<ReturnType<typeof loadedPinned>>, fields: OpenedFields) => {
  s.resolve(
    LoadLastFetch,
    fields.fetch?.ok === true ? VcsHistoryMessage.LastFetchLoaded({ root, at: fields.fetch.at }) : VcsHistoryMessage.LastFetchFailed({ root }),
  )
  s.resolve(
    LoadLogPullRequests,
    fields.pullRequests?.ok === true
      ? VcsHistoryMessage.PullRequestsLoaded({ root, rows: [...fields.pullRequests.rows] })
      : VcsHistoryMessage.PullRequestsFailed({ root }),
  )
  s.resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [], serverProject: null }))

  return s
}

const openedPinned = (fields: OpenedFields = {}) => Effect.map(loadedPinned(fields), s => settleExtras(s, fields))
describe('VCS history pinned to a project', () => {
  it.effect('ReadOpening takes the project param as its root and skips the page scope', () =>
    Effect.gen(function* () {
      // SAFETY: the command body reads only IslandParams and the URL, never the framework services its type requires.
      const run = Effect.gen(function* () {
        const command = yield* ReadOpening
        return yield* command({})
      }).pipe(
        Effect.provide(
          ReadOpening.layer.pipe(
            Layer.provide([
              FocusedThread.layer,
              ScopedProject.layer,
              Layer.succeed(IslandParams, IslandParams.of({ project: root })),
              Layer.succeed(IslandInstance, IslandInstance.of({ id: '' })),
            ]),
          ),
        ),
      ) as Effect.Effect<typeof VcsHistoryMessage.Type, never, never>
      const message = yield* run
      assert.strictEqual(message._tag, 'Opened')
      if (message._tag !== 'Opened') return
      assert.strictEqual(message.pick, root)
      assert.strictEqual(message.pinned, true)
      assert.isUndefined(message.scoped, 'the page project scope is skipped for a pinned project tab')
    }),
  )

  it.effect('scene: the project param pins the root, hides the picker and ignores page scope changes', () =>
    Effect.gen(function* () {
      const s = yield* openedPinned()
      s.expect(Locator.attr('data-vcs-root')).toHaveAttribute('data-vcs-root', root)
      s.expect(Locator.attr('data-vcs-source')).toBeAbsent()
      s.subscription('vcsScopedProject', VcsHistoryMessage.ScopedProject({ project: '/work/other' }))
      s.subscription('vcsPickUrl', VcsHistoryMessage.PickedByUrl({ root: '', q: '', landed: '', avatars: '', revision: '' }))
      s.expectNone()
    }),
  )

  it.effect('scene: the History tab says when the repository last fetched, and never fetched when it has no fetch', () =>
    Effect.gen(function* () {
      const fetched = yield* openedPinned({ fetch: { ok: true, at: now - 2 * minute } })
      fetched.expect(Locator.attr('data-vcs-fetched')).toHaveText('Fetched 2m ago')

      const never = yield* openedPinned({ fetch: { ok: true, at: null } })
      never.expect(Locator.attr('data-vcs-fetched')).toHaveText('never fetched')
    }),
  )

  it.effect('scene: the graph is drawn while the pull request read is still pending', () =>
    Effect.gen(function* () {
      const s = yield* loadedPinned()
      s.expect(Locator.attr('data-vcs-rows', '1')).toExist()
      s.expect(Locator.attr('data-vcs-revision', 'mmmmmmmm')).toExist()
      s.expect(Locator.attr('data-pull-request')).toBeAbsent()
      s.resolve(LoadLastFetch, VcsHistoryMessage.LastFetchFailed({ root }))
      s.resolve(LoadLogPullRequests, VcsHistoryMessage.PullRequestsFailed({ root }))
      s.resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [], serverProject: null }))
    }),
  )

  it.effect('scene: a failing vcs.lastFetch keeps the graph and shows no fetch line', () =>
    Effect.gen(function* () {
      const s = yield* openedPinned({ fetch: { ok: false }, pullRequests: { ok: true, rows: [] } })
      s.expect(Locator.attr('data-vcs-rows', '1')).toExist()
      s.expect(Locator.attr('data-vcs-fetched')).toBeAbsent()
    }),
  )

  it.effect('scene: a failing pull request list keeps the graph and claims no pull request', () =>
    Effect.gen(function* () {
      const s = yield* openedPinned({ fetch: { ok: true, at: null }, pullRequests: { ok: false } })
      s.expect(Locator.attr('data-vcs-rows', '1')).toExist()
      s.expect(Locator.attr('data-pull-request')).toBeAbsent()
      s.expect(Locator.attr('data-vcs-fetched')).toHaveText('never fetched')
    }),
  )

  it.effect('scene: an answer for another root is ignored', () =>
    Effect.gen(function* () {
      const s = yield* loadedPinned()
      s.resolve(LoadLastFetch, VcsHistoryMessage.LastFetchLoaded({ root: '/work/other', at: now - minute }))
      s.resolve(
        LoadLogPullRequests,
        VcsHistoryMessage.PullRequestsLoaded({
          root: '/work/other',
          rows: [rowOf({ number: 42, state: 'merged', mergeCommit: 'c-merge' })],
        }),
      )
      s.resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [], serverProject: null }))
      s.expect(Locator.attr('data-vcs-fetched')).toBeAbsent()
      s.expect(Locator.attr('data-pull-request')).toBeAbsent()
    }),
  )

  it.effect('another root clears the fetch line and chips until its own reads answer', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(VcsHistoryNoDeps, {})
      s.resolve(ReadOpening, pinned)
        .resolve(LoadRoots, VcsHistoryMessage.RootsLoaded({ roots: [], serverProject: null }))
        .resolve(LoadLog, VcsHistoryMessage.Loaded({ log: logOf('jj', 'c-merge'), now }))
        .emitted(IslandEvents.TitleChanged({ title: '' }))
      s.resolve(LoadLastFetch, VcsHistoryMessage.LastFetchLoaded({ root, at: now - 2 * minute }))
      s.resolve(LoadLogPullRequests, VcsHistoryMessage.PullRequestsLoaded({ root, rows: [rowOf({ number: 42, state: 'merged', mergeCommit: 'c-merge' })] }))
      assert.strictEqual(s.model.fetchedAt, now - 2 * minute)
      assert.strictEqual(s.model.pulls.length, 1)
      s.send(VcsHistoryMessage.Loaded({ log: { ...logOf('jj', 'c-merge'), root: '/work/other' }, now }))
      assert.isFalse(s.model.fetchedKnown)
      assert.deepStrictEqual(s.model.pulls, [])
      s.resolve(LoadLastFetch, VcsHistoryMessage.LastFetchFailed({ root: '/work/other' }))
      s.resolve(LoadLogPullRequests, VcsHistoryMessage.PullRequestsFailed({ root: '/work/other' }))
      assert.isFalse(s.model.fetchedKnown)
    }),
  )

  it.effect('scene: a revision row carries the number of the pull request it belongs to', () =>
    Effect.gen(function* () {
      const s = yield* openedPinned({
        mergeCommit: 'c-merge',
        pullRequests: { ok: true, rows: [rowOf({ number: 42, state: 'merged', mergeCommit: 'c-merge' })] },
      })
      s.expect(Locator.attr('data-pull-request', '42')).toHaveText('#42')
      s.expect(Locator.attr('data-vcs-revision', 'mmmmmmmm')).toExist()
    }),
  )
})
