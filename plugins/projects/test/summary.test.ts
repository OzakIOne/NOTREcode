import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type ReviewSummary, ReviewsFailure, reviewsList } from '@notrecode/reviews/contracts'
import { exposureOf } from '@notrecode/runtime-contracts/exposure-groups'
import { threadsTitles, ThreadsStorageFailure } from '@notrecode/threads/contracts'
import { type PlacementFacts, threadsPlacementFacts } from '@notrecode/threads/facts'
import { JjCommandFailed, vcsLog, workspacesRevision } from '@notrecode/workspace/contracts'
import { type PullRequestRow, PullRequestRefused, vcsLastFetch, vcsPullRequestOverview } from '@notrecode/workspace/repository-pull-request-contracts'
import { Effect, Ref } from 'effect'
import { type PartValue, type PullRequestsPart, type ReviewsPart, type ThreadsPart, projectsSummary } from '../src/contracts.ts'
import { projectsPlugin } from '../src/index.ts'

const projectA = '/projects/potager'
const projectB = '/projects/notrecode'
const projectC = '/projects/remote-less'

type LogOutput = typeof vcsLog.output.Type
type TitleRow = (typeof threadsTitles.output.Type)['threads'][number]
type PullRequestListOutput = typeof vcsPullRequestOverview.output.Type
type LastFetchOutput = typeof vcsLastFetch.output.Type

const localParticipant: TitleRow['createdBy'] = { id: 'local', kind: 'human', installation: null }

const threadFact = (thread: string, state: PlacementFacts['state'], newestSeq: number): PlacementFacts => ({
  thread,
  state,
  pinned: false,
  done: false,
  snoozedUntil: null,
  settled: false,
  parent: null,
  empty: false,
  waitingOn: '',
  inLine: false,
  wake: null,
  backgroundJobs: 0,
  waitReason: '',
  startedAt: null,
  endedAt: null,
  newestSeq,
})

const titleRow = (id: string, title: string, project: string | null = null): TitleRow => ({
  ref: id,
  id,
  title,
  project,
  createdBy: localParticipant,
  updatedAt: 1_700_000_000_000,
})

const reviewSummary = (id: string, project: string, createdAt: number): ReviewSummary => ({
  id,
  runId: `run-${id}`,
  threadId: `thread-${id}`,
  agent: 'agent',
  project,
  mode: 'human',
  status: 'pending',
  round: 1,
  createdAt,
  files: 2,
  additions: 12,
  deletions: 4,
  comments: 0,
  tests: null,
  decidedAt: null,
  decidedBy: null,
})

const pullRequest = (number: number, checks: PullRequestRow['checks'], updatedAt: number): PullRequestRow => ({
  number,
  title: `Pull request ${number}`,
  url: `https://github.com/acme/app/pull/${number}`,
  state: 'open',
  draft: false,
  author: 'alice',
  head: `head-${number}`,
  base: 'main',
  headCommit: `head-${number}`,
  mergeCommit: null,
  additions: 10,
  deletions: 2,
  checks,
  failingChecks: checks === 'failing' ? ['unit tests'] : [],
  reviewDecision: null,
  updatedAt,
  mergedAt: null,
})

const logWith = (root: string, commitId: string, timestamp: number, description = 'Last change'): LogOutput => ({
  root,
  vcs: 'jj',
  revset: 'work',
  revisions: [
    {
      changeId: `change-${commitId}`,
      shortId: commitId.slice(0, 4),
      uniquePrefix: commitId.slice(0, 2),
      commitId,
      description,
      empty: false,
      author: 'alice',
      timestamp,
      parents: [],
      bookmarks: [{ name: 'main', remote: null }],
      tags: [],
      workspaces: [],
      workingCopy: false,
      conflict: false,
      immutable: false,
      graph: { lane: 0, color: 0, laneCount: 1, incoming: [], passing: [], outgoing: [] },
    },
  ],
  truncated: false,
  landmarks: [{ id: 'trunk', label: 'main', changeId: `change-${commitId}` }],
  checkout: { kind: 'root', name: 'default', repository: root },
  workspaceRemoved: null,
})

const emptyLog = (root: string): LogOutput => ({
  root,
  vcs: 'jj',
  revset: 'work',
  revisions: [],
  truncated: false,
  landmarks: [],
  checkout: { kind: 'root', name: 'default', repository: root },
  workspaceRemoved: null,
})

interface FixtureOptions {
  readonly omit?: ReadonlyArray<'threads' | 'reviews' | 'workspace'>
  readonly facts?: (input: typeof threadsPlacementFacts.input.Type) => Effect.Effect<{ readonly facts: ReadonlyArray<PlacementFacts> }, ThreadsStorageFailure>
  readonly titles?: (input: typeof threadsTitles.input.Type) => Effect.Effect<{ readonly threads: ReadonlyArray<TitleRow> }, ThreadsStorageFailure>
  readonly reviews?: (input: typeof reviewsList.input.Type) => Effect.Effect<ReadonlyArray<ReviewSummary>, ReviewsFailure>
  readonly pullRequests?: (input: typeof vcsPullRequestOverview.input.Type) => Effect.Effect<PullRequestListOutput, PullRequestRefused>
  readonly lastFetch?: (input: typeof vcsLastFetch.input.Type) => Effect.Effect<LastFetchOutput, PullRequestRefused>
  readonly log?: (input: typeof vcsLog.input.Type) => Effect.Effect<LogOutput, JjCommandFailed>
  readonly revision?: (input: typeof workspacesRevision.input.Type) => Effect.Effect<typeof workspacesRevision.output.Type>
}

const defaultTitles = (input: typeof threadsTitles.input.Type) => Effect.succeed({ threads: input.threads.map(id => titleRow(id, `Title ${id}`)) })

/** The other plugins' reads, answered from memory, so the summary is tested through the kernel without stores. */
const fixturePlugin = (options: FixtureOptions = {}) => {
  const omit = new Set(options.omit ?? [])
  const operations = [
    ...(omit.has('threads') ? [] : [threadsPlacementFacts, threadsTitles]),
    ...(omit.has('reviews') ? [] : [reviewsList]),
    ...(omit.has('workspace') ? [] : [vcsPullRequestOverview, vcsLastFetch, vcsLog, workspacesRevision]),
  ]
  const contributions = [
    ...(omit.has('threads')
      ? []
      : [
          contribute(threadsPlacementFacts).impl({
            name: 'fixture',
            strength: 'default',
            run: input => (options.facts ?? (() => Effect.succeed({ facts: [] })))(input),
          }),
          contribute(threadsTitles).impl({
            name: 'fixture',
            strength: 'default',
            run: input => (options.titles ?? defaultTitles)(input),
          }),
        ]),
    ...(omit.has('reviews')
      ? []
      : [
          contribute(reviewsList).impl({
            name: 'fixture',
            strength: 'default',
            run: input => (options.reviews ?? (() => Effect.succeed([])))(input),
          }),
        ]),
    ...(omit.has('workspace')
      ? []
      : [
          contribute(vcsPullRequestOverview).impl({
            name: 'fixture',
            strength: 'default',
            run: input =>
              (
                options.pullRequests ??
                (asked =>
                  Effect.succeed({
                    root: asked.root,
                    readAt: 1_700_000_000_000,
                    slug: 'acme/app',
                    rows: [],
                  }))
              )(input),
          }),
          contribute(vcsLastFetch).impl({
            name: 'fixture',
            strength: 'default',
            run: input => (options.lastFetch ?? (asked => Effect.succeed({ root: asked.root, vcs: 'jj' as const, at: null, source: 'none' as const })))(input),
          }),
          contribute(vcsLog).impl({
            name: 'fixture',
            strength: 'default',
            run: input => (options.log ?? (asked => Effect.succeed(emptyLog(asked.root ?? '/repo'))))(input),
          }),
          contribute(workspacesRevision).impl({
            name: 'fixture',
            strength: 'default',
            run: input => (options.revision ?? (() => Effect.succeed({ changeId: 'change', commitId: 'commit', repos: [] })))(input),
          }),
        ]),
  ]
  return definePlugin({ id: 'projects-fixture', version: '1.0.0', operations, setup: Effect.succeed(contributions) })
}

const threadsOf = (value: PartValue | undefined): ThreadsPart => {
  if (value?._tag !== 'Threads') throw new Error(`expected a Threads value, got ${value?._tag ?? 'nothing'}`)
  return value
}

const reviewsOf = (value: PartValue | undefined): ReviewsPart => {
  if (value?._tag !== 'Reviews') throw new Error(`expected a Reviews value, got ${value?._tag ?? 'nothing'}`)
  return value
}

const pullRequestsOf = (value: PartValue | undefined): PullRequestsPart => {
  if (value?._tag !== 'PullRequests') throw new Error(`expected a PullRequests value, got ${value?._tag ?? 'nothing'}`)
  return value
}

const unknownOf = (value: PartValue | undefined) => {
  if (value?._tag !== 'Unknown') throw new Error(`expected an Unknown value, got ${value?._tag ?? 'nothing'}`)
  return value
}

describe('projects.summary', () => {
  it.effect("counts a project's threads from placement facts, names up to three that need you with their titles", () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* makeKernel([
        fixturePlugin({
          facts: input =>
            Effect.succeed({
              facts:
                input.project === projectA
                  ? [
                      threadFact('t-working-new', 'working', 5),
                      threadFact('t-working-old', 'working', 2),
                      threadFact('t-waiting', 'waiting', 4),
                      threadFact('t-failed', 'failed', 3),
                      threadFact('t-idle', 'idle', 9),
                    ]
                  : [],
            }),
          titles: input =>
            Ref.update(asked, lists => [...lists, ...input.threads]).pipe(Effect.as({ threads: input.threads.map(id => titleRow(id, `Title ${id}`)) })),
        }),
        projectsPlugin(),
      ])

      const answer = yield* kernel.invoke(projectsSummary, { part: 'threads', projects: [projectA, projectB] })
      assert.strictEqual(answer.part, 'threads')
      assert.deepStrictEqual(
        answer.rows.map(row => row.project),
        [projectA, projectB],
      )
      const first = threadsOf(answer.rows[0]?.value)
      assert.strictEqual(first.working, 2)
      assert.strictEqual(first.waiting, 1)
      assert.strictEqual(first.failed, 1)
      assert.deepStrictEqual(first.waitingIds, ['t-waiting'])
      assert.deepStrictEqual(first.items, [
        { id: 't-waiting', title: 'Title t-waiting', state: 'waiting' },
        { id: 't-failed', title: 'Title t-failed', state: 'failed' },
        { id: 't-working-new', title: 'Title t-working-new', state: 'working' },
        { id: 't-working-old', title: 'Title t-working-old', state: 'working' },
      ])
      const second = threadsOf(answer.rows[1]?.value)
      assert.deepStrictEqual(
        { working: second.working, waiting: second.waiting, failed: second.failed, waitingIds: second.waitingIds, items: second.items },
        { working: 0, waiting: 0, failed: 0, waitingIds: [], items: [] },
      )
      assert.deepStrictEqual(yield* Ref.get(asked), ['t-waiting', 't-failed', 't-working-new', 't-working-old'])
    }).pipe(Effect.scoped),
  )

  it.effect('sends up to three threads per state, waiting then failed then working, attention first', () =>
    Effect.gen(function* () {
      const facts = [
        threadFact('w1', 'waiting', 1),
        threadFact('w4', 'waiting', 4),
        threadFact('w2', 'waiting', 2),
        threadFact('w3', 'waiting', 3),
        threadFact('f1', 'failed', 1),
        threadFact('f4', 'failed', 4),
        threadFact('f2', 'failed', 2),
        threadFact('f3', 'failed', 3),
        threadFact('k1', 'working', 1),
        threadFact('k4', 'working', 4),
        threadFact('k2', 'working', 2),
        threadFact('k3', 'working', 3),
      ]
      const kernel = yield* makeKernel([fixturePlugin({ facts: () => Effect.succeed({ facts }) }), projectsPlugin()])
      const answer = yield* kernel.invoke(projectsSummary, { part: 'threads', projects: [projectA] })
      const value = threadsOf(answer.rows[0]?.value)
      assert.deepStrictEqual(
        value.items.map(item => [item.id, item.state]),
        [
          ['w4', 'waiting'],
          ['w3', 'waiting'],
          ['w2', 'waiting'],
          ['f4', 'failed'],
          ['f3', 'failed'],
          ['f2', 'failed'],
          ['k4', 'working'],
          ['k3', 'working'],
          ['k2', 'working'],
        ],
      )
    }).pipe(Effect.scoped),
  )

  it.effect('reads reviews through the project filter and marks a full page as capped', () =>
    Effect.gen(function* () {
      const filters = yield* Ref.make<ReadonlyArray<typeof reviewsList.input.Type>>([])
      const kernel = yield* makeKernel([
        fixturePlugin({
          reviews: input =>
            Ref.update(filters, list => [...list, input]).pipe(
              Effect.as(
                input.project === projectA
                  ? Array.from({ length: 100 }, (_, index) => reviewSummary(`r-${index}`, projectA, 1_700_000_000_000 - index * 1_000))
                  : [reviewSummary('r-b', projectB, 1_700_000_000_000)],
              ),
            ),
          titles: input =>
            Effect.succeed({
              threads: input.threads.map(id => titleRow(id, id === 'thread-r-0' ? 'Review thread' : 'Another thread')),
            }),
        }),
        projectsPlugin(),
      ])

      const answer = yield* kernel.invoke(projectsSummary, { part: 'reviews', projects: [projectA, projectB] })
      const rows = answer.rows.map(row => ({ project: row.project, value: reviewsOf(row.value) }))
      assert.deepStrictEqual(
        rows.map(row => row.project),
        [projectA, projectB],
      )
      assert.strictEqual(rows[0]?.value.waiting, 100)
      assert.isTrue(rows[0]?.value.capped)
      assert.deepStrictEqual(rows[0]?.value.newest, {
        reviewId: 'r-0',
        threadId: 'thread-r-0',
        title: 'Review thread',
        files: 2,
        commits: ['commit'],
      })
      assert.strictEqual(rows[0]?.value.threadIds.length, 100)
      assert.strictEqual(rows[0]?.value.threadIds[0], 'thread-r-0')
      assert.strictEqual(rows[1]?.value.waiting, 1)
      assert.isFalse(rows[1]?.value.capped)
      assert.deepStrictEqual(rows[1]?.value.newest, {
        reviewId: 'r-b',
        threadId: 'thread-r-b',
        title: 'Another thread',
        files: 2,
        commits: ['commit'],
      })
      assert.deepStrictEqual(rows[1]?.value.threadIds, ['thread-r-b'])
      const calls = yield* Ref.get(filters)
      assert.isTrue(calls.some(call => call.project === projectA && call.status === 'pending'))
      assert.isTrue(calls.some(call => call.project === projectB && call.status === 'pending'))
    }).pipe(Effect.scoped),
  )

  it.effect('answers Unknown off for a part whose plugin is not loaded', () =>
    Effect.gen(function* () {
      const bare = yield* makeKernel([projectsPlugin()])
      for (const part of ['threads', 'reviews', 'pullRequests', 'history', 'checks'] as const) {
        const answer = yield* bare.invoke(projectsSummary, { part, projects: [projectA] })
        const value = unknownOf(answer.rows[0]?.value)
        assert.strictEqual(value.reason, 'off')
        assert.include(value.hint, 'plugins enable')
      }

      const threadsOff = yield* makeKernel([fixturePlugin({ omit: ['threads'] }), projectsPlugin()])
      const threads = yield* threadsOff.invoke(projectsSummary, { part: 'threads', projects: [projectA] })
      assert.strictEqual(unknownOf(threads.rows[0]?.value).reason, 'off')
      const reviews = yield* threadsOff.invoke(projectsSummary, { part: 'reviews', projects: [projectB] })
      assert.strictEqual(reviewsOf(reviews.rows[0]?.value).waiting, 0)

      const workspaceOff = yield* makeKernel([fixturePlugin({ omit: ['workspace'] }), projectsPlugin()])
      const pullRequests = yield* workspaceOff.invoke(projectsSummary, { part: 'pullRequests', projects: [projectA] })
      assert.strictEqual(unknownOf(pullRequests.rows[0]?.value).reason, 'off')
      const history = yield* workspaceOff.invoke(projectsSummary, { part: 'history', projects: [projectA] })
      assert.strictEqual(unknownOf(history.rows[0]?.value).reason, 'off')
      const checks = yield* workspaceOff.invoke(projectsSummary, { part: 'checks', projects: [projectA] })
      assert.strictEqual(unknownOf(checks.rows[0]?.value).reason, 'off')
    }).pipe(Effect.scoped),
  )

  it.effect("answers Unknown denied when the caller's grant lacks a part's read", () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([fixturePlugin(), projectsPlugin()])
      const grant = new Set(['projects.summary'])
      const denied = (value: PartValue | undefined, operation: string) => {
        const unknown = unknownOf(value)
        assert.strictEqual(unknown.reason, 'denied')
        assert.include(unknown.message, operation)
        assert.include(unknown.hint, operation)
      }

      const threads = yield* kernel.invoke(projectsSummary, { part: 'threads', projects: [projectA] }).pipe(Effect.provideService(CallerGrant, grant))
      denied(threads.rows[0]?.value, 'threads.titles')
      const reviews = yield* kernel.invoke(projectsSummary, { part: 'reviews', projects: [projectA] }).pipe(Effect.provideService(CallerGrant, grant))
      denied(reviews.rows[0]?.value, 'reviews.list')
      const pullRequests = yield* kernel.invoke(projectsSummary, { part: 'pullRequests', projects: [projectA] }).pipe(Effect.provideService(CallerGrant, grant))
      denied(pullRequests.rows[0]?.value, 'vcs.pullRequest.overview')
      const history = yield* kernel.invoke(projectsSummary, { part: 'history', projects: [projectA] }).pipe(Effect.provideService(CallerGrant, grant))
      denied(history.rows[0]?.value, 'vcs.log')
      const checks = yield* kernel.invoke(projectsSummary, { part: 'checks', projects: [projectA] }).pipe(Effect.provideService(CallerGrant, grant))
      denied(checks.rows[0]?.value, 'vcs.pullRequest.overview')

      const allowed = new Set(['projects.summary', 'threads.titles', 'reviews.list', 'vcs.pullRequest.overview', 'vcs.log', 'vcs.lastFetch'])
      const allowedThreads = yield* kernel.invoke(projectsSummary, { part: 'threads', projects: [projectA] }).pipe(Effect.provideService(CallerGrant, allowed))
      assert.strictEqual(allowedThreads.rows[0]?.value._tag, 'Threads')
      const allowedHistory = yield* kernel.invoke(projectsSummary, { part: 'history', projects: [projectA] }).pipe(Effect.provideService(CallerGrant, allowed))
      assert.strictEqual(allowedHistory.rows[0]?.value._tag, 'History')
      const allowedChecks = yield* kernel.invoke(projectsSummary, { part: 'checks', projects: [projectA] }).pipe(Effect.provideService(CallerGrant, allowed))
      assert.strictEqual(allowedChecks.rows[0]?.value._tag, 'Checks')
    }).pipe(Effect.scoped),
  )

  it.effect("keeps one project's failure as that project's Unknown failed with the source hint", () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        fixturePlugin({
          reviews: input =>
            input.project === projectA
              ? Effect.fail(
                  new ReviewsFailure({
                    message: 'the review store is locked',
                    hint: 'Wait a moment, then retry the summary.',
                  }),
                )
              : Effect.succeed([reviewSummary('r-b', projectB, 1_700_000_000_000)]),
        }),
        projectsPlugin(),
      ])

      const answer = yield* kernel.invoke(projectsSummary, { part: 'reviews', projects: [projectA, projectB] })
      const failed = unknownOf(answer.rows[0]?.value)
      assert.strictEqual(failed.reason, 'failed')
      assert.include(failed.message, 'review store is locked')
      assert.strictEqual(failed.hint, 'Wait a moment, then retry the summary.')
      assert.strictEqual(reviewsOf(answer.rows[1]?.value).waiting, 1)
    }).pipe(Effect.scoped),
  )

  it.effect('names a missing token and a missing repository on the Unknown it answers', () =>
    Effect.gen(function* () {
      const configHint = ['notre', 'config', 'set', 'workspace.pullRequests.github.secret', 'secret:GITHUB'].join(' ')
      const kernel = yield* makeKernel([
        fixturePlugin({
          pullRequests: input =>
            Effect.fail(
              input.root === projectA
                ? new PullRequestRefused({
                    message: 'Pull requests need a GitHub token: this installation configures no forge token reference.',
                    hint: `Turn it on with \`${configHint}\`, then retry.`,
                    reason: 'noToken',
                  })
                : input.root === projectB
                  ? new PullRequestRefused({
                      message: `${projectB} is not a jj or git repository.`,
                      hint: 'Pass a repository path, then retry.',
                      reason: 'notRepository',
                    })
                  : new PullRequestRefused({
                      message: `${projectC} has no origin remote to read pull requests from.`,
                      hint: 'Add a GitHub or GitLab remote, then retry.',
                      reason: 'noRemote',
                    }),
            ),
        }),
        projectsPlugin(),
      ])

      const answer = yield* kernel.invoke(projectsSummary, { part: 'pullRequests', projects: [projectA, projectB, projectC] })
      const noToken = unknownOf(answer.rows[0]?.value)
      assert.strictEqual(noToken.reason, 'noToken')
      assert.include(noToken.hint, 'workspace.pullRequests.github.secret')
      assert.strictEqual(unknownOf(answer.rows[1]?.value).reason, 'notRepository')
      assert.strictEqual(unknownOf(answer.rows[2]?.value).reason, 'noRemote')
    }).pipe(Effect.scoped),
  )

  it.effect('says when the pull request read filled its page, and an unnamed refusal stays failed', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        fixturePlugin({
          pullRequests: input =>
            input.root === projectA
              ? Effect.succeed({
                  root: input.root,
                  readAt: 1_700_000_000_000,
                  slug: 'acme/app',
                  rows: Array.from({ length: 50 }, (_, index) => pullRequest(index + 1, 'passing', index)),
                })
              : Effect.fail(new PullRequestRefused({ message: `${projectB} has no origin remote.`, hint: 'Add one, then retry.' })),
        }),
        projectsPlugin(),
      ])

      const answer = yield* kernel.invoke(projectsSummary, { part: 'pullRequests', projects: [projectA, projectB] })
      assert.isTrue(pullRequestsOf(answer.rows[0]?.value).capped)
      assert.strictEqual(unknownOf(answer.rows[1]?.value).reason, 'failed', 'the reason is the typed field, never the words')
    }).pipe(Effect.scoped),
  )

  it.effect('reads open pull requests and counts failing checks, newest three', () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<typeof vcsPullRequestOverview.input.Type>>([])
      const kernel = yield* makeKernel([
        fixturePlugin({
          pullRequests: input =>
            Ref.update(asked, list => [...list, input]).pipe(
              Effect.as({
                root: input.root,
                readAt: 1_700_000_000_000,
                slug: 'acme/app',
                rows: [pullRequest(4, 'failing', 4_000), pullRequest(3, 'passing', 3_000), pullRequest(2, 'pending', 2_000), pullRequest(1, 'failing', 1_000)],
              }),
            ),
        }),
        projectsPlugin(),
      ])

      const answer = yield* kernel.invoke(projectsSummary, { part: 'pullRequests', projects: [projectA] })
      const value = pullRequestsOf(answer.rows[0]?.value)
      assert.strictEqual(value.open, 4)
      assert.strictEqual(value.failing, 2)
      assert.deepStrictEqual(
        value.newest.map(row => row.number),
        [4, 3, 2],
      )
      assert.isFalse(value.capped)
      const calls = yield* Ref.get(asked)
      assert.deepInclude(calls, { root: projectA, state: 'open', maxAge: 60_000 })
    }).pipe(Effect.scoped),
  )

  it.effect('reads the last revision and last fetch age', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        fixturePlugin({
          log: input => Effect.succeed(input.root === projectA ? logWith(projectA, 'abcd1234', 1_700_000_000_000, 'Move prices to cents') : emptyLog(projectB)),
          lastFetch: input =>
            Effect.succeed({
              root: input.root,
              vcs: 'jj' as const,
              at: input.root === projectA ? 1_700_000_100_000 : null,
              source: input.root === projectA ? ('jj-op-log' as const) : ('none' as const),
            }),
        }),
        projectsPlugin(),
      ])

      const answer = yield* kernel.invoke(projectsSummary, { part: 'history', projects: [projectA, projectB] })
      const first = answer.rows[0]?.value
      assert.strictEqual(first?._tag, 'History')
      if (first?._tag === 'History') {
        assert.deepStrictEqual(first.last, {
          commitId: 'abcd1234',
          shortId: 'abcd',
          description: 'Move prices to cents',
          at: 1_700_000_000_000,
          author: 'alice',
          bookmarks: ['main'],
        })
        assert.strictEqual(first.fetchedAt, 1_700_000_100_000)
      }
      const second = answer.rows[1]?.value
      assert.strictEqual(second?._tag, 'History')
      if (second?._tag === 'History') {
        assert.isNull(second.last)
        assert.isNull(second.fetchedAt)
      }
    }).pipe(Effect.scoped),
  )

  it.effect('reports a history read failure with the source hint', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        fixturePlugin({
          log: () =>
            Effect.fail(
              new JjCommandFailed({
                command: 'jj log',
                exitCode: 1,
                stderr: 'not a jj repository',
                hint: 'Check that jj can read this repository, then retry.',
              }),
            ),
        }),
        projectsPlugin(),
      ])

      const answer = yield* kernel.invoke(projectsSummary, { part: 'history', projects: [projectA] })
      const failed = unknownOf(answer.rows[0]?.value)
      assert.strictEqual(failed.reason, 'failed')
      assert.include(failed.hint, 'Check that jj can read this repository')
    }).pipe(Effect.scoped),
  )

  it.effect('the reviews part carries the thread commits and the history part the last bookmarks, and neither reads the forge', () =>
    Effect.gen(function* () {
      const forgeCalls = yield* Ref.make(0)
      const kernel = yield* makeKernel([
        fixturePlugin({
          reviews: () => Effect.succeed([reviewSummary('r1', projectA, 1_700_000_000_000)]),
          revision: input =>
            Effect.succeed({
              changeId: 'change-1',
              commitId: input.thread === 'thread-r1' ? 'c-head' : 'other',
              repos: [],
            }),
          log: () => Effect.succeed(logWith(projectA, 'rev-1', 1_700_000_000_000, 'Move prices to cents')),
          pullRequests: () => Ref.update(forgeCalls, count => count + 1).pipe(Effect.andThen(Effect.never)),
        }),
        projectsPlugin(),
      ])
      const reviewsAnswer = yield* kernel.invoke(projectsSummary, { part: 'reviews', projects: [projectA] })
      const reviews = reviewsOf(reviewsAnswer.rows[0]?.value)
      assert.deepStrictEqual(reviews.newest?.commits, ['c-head'])
      const historyAnswer = yield* kernel.invoke(projectsSummary, { part: 'history', projects: [projectA] })
      const history = historyAnswer.rows[0]?.value
      assert.strictEqual(history?._tag, 'History')
      if (history?._tag === 'History') assert.deepStrictEqual(history.last?.bookmarks, ['main'])
      assert.strictEqual(yield* Ref.get(forgeCalls), 0)
    }).pipe(Effect.scoped),
  )

  it.effect('the checks part maps the forge rows and answers its refusal as the read names it', () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<typeof vcsPullRequestOverview.input.Type>>([])
      const kernel = yield* makeKernel([
        fixturePlugin({
          pullRequests: input =>
            Ref.update(asked, list => [...list, input]).pipe(
              Effect.as({
                root: input.root,
                readAt: 1_700_000_000_000,
                slug: 'acme/app',
                rows: [
                  { ...pullRequest(42, 'passing', 2_000), headCommit: 'head-42', mergeCommit: null, head: 'topic-42' },
                  { ...pullRequest(41, 'failing', 1_000), state: 'merged' as const, headCommit: 'head-41', mergeCommit: 'merge-41', head: 'closed-41' },
                ],
              }),
            ),
        }),
        projectsPlugin(),
      ])
      const answer = yield* kernel.invoke(projectsSummary, { part: 'checks', projects: [projectA] })
      const value = answer.rows[0]?.value
      assert.strictEqual(value?._tag, 'Checks')
      if (value?._tag === 'Checks') {
        assert.deepStrictEqual(value.rows, [
          { headCommit: 'head-42', mergeCommit: null, head: 'topic-42', open: true, checks: 'passing' },
          { headCommit: 'head-41', mergeCommit: 'merge-41', head: 'closed-41', open: false, checks: 'failing' },
        ])
      }
      assert.deepInclude(yield* Ref.get(asked), { root: projectA, state: 'all', maxAge: 60_000 })

      const refused = yield* makeKernel([
        fixturePlugin({
          pullRequests: () =>
            Effect.fail(
              new PullRequestRefused({
                message: `${projectA} has no origin remote to read pull requests from.`,
                hint: 'Add a GitHub or GitLab remote, then retry.',
                reason: 'noRemote',
              }),
            ),
        }),
        projectsPlugin(),
      ])
      const failed = yield* refused.invoke(projectsSummary, { part: 'checks', projects: [projectA] })
      assert.strictEqual(unknownOf(failed.rows[0]?.value).reason, 'noRemote')
    }).pipe(Effect.scoped),
  )
})

describe('projects.summary exposure', () => {
  const operations = projectsPlugin().operations ?? []
  const expand = (expose: ReadonlyArray<string>) => exposureOf({ expose, operations })

  it('is served to @admin, never to @default, @ui or @guest', () => {
    for (const group of ['@default', '@ui', '@guest']) assert.notInclude(expand([group]), 'projects.summary')
    assert.include(expand(['@admin']), 'projects.summary')
  })
})
