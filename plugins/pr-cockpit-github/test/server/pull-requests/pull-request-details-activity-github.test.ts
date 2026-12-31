import '@notrecode/pr-cockpit/testing/no-network'
import { describe, expect, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { prCockpitPlugin } from '@notrecode/pr-cockpit'
import { makePullRequestDetail, makePullRequestTarget } from '@notrecode/pr-cockpit/testing/pull-request-fixtures'
import { makeScriptedChildProcessSpawner } from '@notrecode/pr-cockpit/testing/scripted-child-process-spawner'
import { layerInMemorySqlClient } from '@notrecode/pr-cockpit/testing/node-sqlite-sql-client'
import { Effect, FileSystem, Layer, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { ChildProcessSpawner } from 'effect/process'
import { GitHubRequestFailed } from '../../../src/github-port.ts'
import type { GitHubGraphqlVariable } from '../../../src/github-port.ts'
import { prCockpitGitHubPlugin } from '../../../src/plugin.ts'
import type { ReplayedGraphqlCall } from '../../support/replaying-github-port.ts'
import type { GraphqlReplay } from '../../support/replaying-github-port.ts'

const target = makePullRequestTarget(7)
const openDetail = makePullRequestDetail({ number: 7, title: 'Add the merge queue', checksState: 'pending' })

const ActivityView = Schema.Struct({
  headSha: Schema.String,
  comments: Schema.Array(Schema.Struct({ id: Schema.String })),
  reviews: Schema.Array(Schema.Struct({ id: Schema.String })),
  threads: Schema.Array(Schema.Struct({ id: Schema.String })),
  truncated: Schema.Boolean,
  commentsTruncated: Schema.Boolean,
  reviewsTruncated: Schema.Boolean,
  threadsTruncated: Schema.Boolean,
  commentsTotalCount: Schema.Int,
  reviewsTotalCount: Schema.Int,
  threadsTotalCount: Schema.Int,
})
const ActivityAnswer = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('Found'), activity: ActivityView, fetchedAt: Schema.DateTimeUtcFromString }),
  Schema.Struct({
    _tag: Schema.Literals(['NotFound', 'UnsupportedHost', 'ForgeRequestFailed', 'SignInRequired']),
    host: Schema.optional(Schema.String),
    forgeName: Schema.optional(Schema.String),
    message: Schema.optional(Schema.String),
  }),
])
const decodeActivityAnswer = Schema.decodeUnknownEffect(ActivityAnswer)

const operationNameOf = (query: string): string => /^\s*(?:query|mutation)\s+(?<name>\w+)/u.exec(query)?.groups?.name ?? 'anonymous'

const GraphqlVariable: Schema.Codec<GitHubGraphqlVariable> = Schema.suspend(() =>
  Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null, Schema.Array(GraphqlVariable), Schema.Record(Schema.String, GraphqlVariable)]),
)
const RequestBody = Schema.Struct({
  query: Schema.optionalKey(Schema.String),
  variables: Schema.optionalKey(Schema.Record(Schema.String, GraphqlVariable)),
})
const decodeRequestBody = Schema.decodeUnknownSync(Schema.fromJsonString(RequestBody))

const makeGraphqlFetch = (answers: Array<GraphqlReplay>) => {
  let next = 0
  const calls: Array<ReplayedGraphqlCall> = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    expect(String(input)).toBe('https://api.github.com/graphql')
    const body = decodeRequestBody(String(init?.body ?? '{}'))
    const operationName = operationNameOf(body.query ?? '')
    if (operationName === 'PrCockpitViewer') {
      return Response.json({ data: { viewer: { login: 'ada' } } })
    }
    calls.push({ operationName, variables: body.variables ?? {} })
    const replay = answers[next++]
    if (replay === undefined) {
      return new Response('No GitHub answer was prepared', { status: 500 })
    }
    if (replay._tag === 'Failure') {
      const status = replay.error._tag === 'GitHubRequestFailed' && replay.error.status !== null ? replay.error.status : 500
      return new Response(replay.error.message, { status })
    }
    return Response.json({ data: replay.data, ...(replay.errors === undefined ? {} : { errors: replay.errors }) })
  }
  return { fetch, calls: () => [...calls] }
}

const activityServer = (answers: Array<GraphqlReplay> = []) =>
  Effect.gen(function* () {
    const graphql = makeGraphqlFetch(answers)
    const scripted = makeScriptedChildProcessSpawner(command =>
      command.command === 'gh' && command.args.join(' ') === 'auth token --hostname github.com'
        ? { _tag: 'Exited' as const, exitCode: 0, stdout: 'gh-token\n' }
        : { _tag: 'NotInstalled' as const },
    )
    const services = Layer.mergeAll(FileSystem.layerNoop({}), Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, scripted.spawner), layerInMemorySqlClient)
    const kernel = yield* makeKernel([prCockpitPlugin, prCockpitGitHubPlugin({ fetch: graphql.fetch })]).pipe(Effect.provide(services))

    return {
      answers,
      calls: graphql.calls,
      activity: (input: Schema.Json) => kernel.invokeEncoded('prCockpit.pullRequests.activity', input).pipe(Effect.flatMap(decodeActivityAnswer)),
    }
  })

type ActivityConnectionSpec = {
  readonly ids: ReadonlyArray<string>
  readonly next?: string | null
  readonly total?: number
}

interface ActivityReplaySpec {
  readonly head?: string
  readonly comments?: ActivityConnectionSpec | null
  readonly reviews?: ActivityConnectionSpec | null
  readonly threads?: ActivityConnectionSpec | null
}

const remarkNode = (id: string) => ({
  id,
  body: `Body of ${id}`,
  createdAt: '2026-12-13T10:00:00Z',
  lastEditedAt: null,
  url: `https://github.com/octo-org/octo-repo/pull/7#${id}`,
  isMinimized: false,
  author: { login: 'grace', avatarUrl: 'https://avatars.example/grace' },
  reactionGroups: [],
})
const commentNode = (id: string) => ({ ...remarkNode(id), viewerDidAuthor: false, viewerCanUpdate: true })
const reviewNode = (id: string, head: string) => ({
  ...remarkNode(id),
  state: 'APPROVED',
  submittedAt: '2026-12-13T12:00:00Z',
  commit: { oid: head },
  viewerDidAuthor: false,
})
const threadNode = (id: string) => ({
  id,
  path: 'src/queue.ts',
  diffSide: 'RIGHT',
  line: 12,
  startLine: null,
  isResolved: false,
  isOutdated: false,
  viewerCanReply: true,
  viewerCanResolve: true,
  viewerCanUnresolve: false,
  firstComment: { nodes: [{ diffHunk: '@@ -10,2 +10,3 @@\n+const open = true' }] },
  comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ ...commentNode(`${id}-comment`), state: 'SUBMITTED' }] },
})
const connection = <Node>(spec: ActivityConnectionSpec, node: (id: string) => Node) => ({
  totalCount: spec.total ?? spec.ids.length,
  pageInfo: { hasNextPage: (spec.next ?? null) !== null, endCursor: spec.next ?? null },
  nodes: spec.ids.map(node),
})
const activityReplay = (spec: ActivityReplaySpec = {}): GraphqlReplay => {
  const head = spec.head ?? openDetail.headSha
  const comments = spec.comments === null ? null : (spec.comments ?? { ids: [] })
  const reviews = spec.reviews === null ? null : (spec.reviews ?? { ids: [] })
  const threads = spec.threads === null ? null : (spec.threads ?? { ids: [] })
  const pullRequest = {
    id: 'PR_kwDOAbCdEf5xYz12',
    headRefOid: head,
    locked: false,
    viewerDidAuthor: false,
    reactionGroups: [],
    ...(comments === null ? null : { comments: connection(comments, commentNode) }),
    ...(reviews === null ? null : { reviews: connection(reviews, id => reviewNode(id, head)) }),
    ...(threads === null ? null : { reviewThreads: connection(threads, threadNode) }),
  }
  return {
    _tag: 'Answer',
    data: { repository: { viewerPermission: 'WRITE', isArchived: false, pullRequest } },
  }
}

const firstActivityVariables = {
  owner: 'octo-org',
  name: 'octo-repo',
  number: 7,
  withComments: true,
  withReviews: true,
  withThreads: true,
  commentsAfter: null,
  reviewsAfter: null,
  threadsAfter: null,
}

const fiveThreadPages = (head: string, total: number) =>
  Array.from({ length: 5 }, (_, index) =>
    activityReplay({
      head,
      threads: { ids: [`t${index + 1}`], next: `t${index + 1}`, total },
    }),
  )

describe('PullRequestDetails.activity through the GitHub plugin', () => {
  it.effect('keeps today’s five-page read and requests when depth is left out', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 12, 0, 0))
      const server = yield* activityServer(fiveThreadPages(openDetail.headSha, 100))

      const answer = yield* server.activity(target)

      expect(server.calls()).toHaveLength(5)
      expect(server.calls()[0]?.variables).toEqual(firstActivityVariables)
      expect(answer).toMatchObject({
        _tag: 'Found',
        activity: {
          truncated: true,
          commentsTruncated: false,
          threadsTruncated: true,
          reviewsTruncated: false,
          threadsTotalCount: 100,
        },
        fetchedAt: expect.objectContaining({ epochMilliseconds: Date.UTC(2026, 11, 13, 12, 0, 0) }),
      })
      yield* server.activity(target)
      expect(server.calls()).toHaveLength(5)
    }),
  )

  it.effect('reads ten pages from scratch when depth is 2 with nothing cached for depth 1', () =>
    Effect.gen(function* () {
      const pages = Array.from({ length: 10 }, (_, index) =>
        activityReplay({
          threads: { ids: [`t${index + 1}`], next: index < 9 ? `t${index + 1}` : null, total: 10 },
        }),
      )
      const server = yield* activityServer(pages)

      const answer = yield* server.activity({ ...target, depth: 2 })

      expect(server.calls()).toHaveLength(10)
      expect(server.calls()[0]?.variables).toEqual(firstActivityVariables)
      expect(answer).toMatchObject({
        _tag: 'Found',
        activity: { threadsTruncated: false, threadsTotalCount: 10 },
      })
      if (answer._tag === 'Found') {
        expect(answer.activity.threads.map(({ id }) => id)).toEqual(pages.map((_, index) => `t${index + 1}`))
      }
    }),
  )

  it.effect('continues depth 2 from the cached depth 1 with only the following pages and the kinds that have more', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 12, 0, 0))
      const firstPages = [
        activityReplay({
          comments: { ids: ['c1'], total: 1 },
          reviews: { ids: ['r1'], next: 'r1', total: 2 },
          threads: { ids: ['t1'], next: 't1', total: 6 },
        }),
        activityReplay({
          comments: null,
          reviews: { ids: ['r2'], total: 2 },
          threads: { ids: ['t2'], next: 't2', total: 6 },
        }),
        activityReplay({ comments: null, reviews: null, threads: { ids: ['t3'], next: 't3', total: 6 } }),
        activityReplay({ comments: null, reviews: null, threads: { ids: ['t4'], next: 't4', total: 6 } }),
        activityReplay({ comments: null, reviews: null, threads: { ids: ['t5'], next: 't5', total: 6 } }),
      ]
      const server = yield* activityServer(firstPages)
      const shallow = yield* server.activity(target)
      expect(server.calls()).toHaveLength(5)
      expect(shallow).toMatchObject({ _tag: 'Found', activity: { threadsTruncated: true } })

      server.answers.push(activityReplay({ comments: null, reviews: null, threads: { ids: ['t6'], total: 6 } }))
      yield* TestClock.adjust('10 seconds')
      const deep = yield* server.activity({ ...target, depth: 2 })

      expect(server.calls()).toHaveLength(6)
      expect(server.calls()[5]?.variables).toEqual({
        owner: 'octo-org',
        name: 'octo-repo',
        number: 7,
        withComments: false,
        withReviews: false,
        withThreads: true,
        commentsAfter: null,
        reviewsAfter: null,
        threadsAfter: 't5',
      })
      expect(deep).toMatchObject({
        _tag: 'Found',
        activity: {
          truncated: false,
          threadsTruncated: false,
          commentsTruncated: false,
          reviewsTruncated: false,
          commentsTotalCount: 1,
          reviewsTotalCount: 2,
          threadsTotalCount: 6,
        },
        fetchedAt: expect.objectContaining({ epochMilliseconds: Date.UTC(2026, 11, 13, 12, 0, 0) }),
      })
      if (deep._tag === 'Found') {
        expect(deep.activity.comments.map(({ id }) => id)).toEqual(['c1'])
        expect(deep.activity.reviews.map(({ id }) => id)).toEqual(['r1', 'r2'])
        expect(deep.activity.threads.map(({ id }) => id)).toEqual(['t1', 't2', 't3', 't4', 't5', 't6'])
        expect(Object.keys(deep.activity)).not.toContain('cursors')
      }
    }),
  )

  it.effect('fails a deeper read when one of its pages fails and keeps the cached depth before it', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 12, 0, 0))
      const server = yield* activityServer(fiveThreadPages(openDetail.headSha, 10))
      const shallow = yield* server.activity(target)
      expect(server.calls()).toHaveLength(5)

      server.answers.push(activityReplay({ comments: null, reviews: null, threads: { ids: ['t6'], next: 't6', total: 10 } }), {
        _tag: 'Failure',
        error: new GitHubRequestFailed({ host: target.host, status: 500, message: 'GitHub answered 500' }),
      })
      const failed = yield* server.activity({ ...target, depth: 2 })

      expect(server.calls()).toHaveLength(7)
      expect(failed).toMatchObject({ _tag: 'ForgeRequestFailed', host: 'github.com', message: expect.stringContaining('GitHub answered 500') })
      const again = yield* server.activity(target)
      expect(server.calls()).toHaveLength(7)
      expect(again).toEqual(shallow)
    }),
  )

  it.effect('reads everything again and stamps the fresh read when the head commit moves between the two parts', () =>
    Effect.gen(function* () {
      const oldHead = openDetail.headSha
      const newHead = '1234567890abcdef1234567890abcdef12345678'
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 12, 0, 0))
      const server = yield* activityServer(fiveThreadPages(oldHead, 6))
      yield* server.activity(target)
      expect(server.calls()).toHaveLength(5)

      server.answers.push(
        activityReplay({ head: newHead, comments: null, reviews: null, threads: { ids: ['probe'], total: 1 } }),
        activityReplay({
          head: newHead,
          comments: { ids: ['c-new'], total: 1 },
          threads: { ids: ['fresh'], total: 1 },
        }),
      )
      yield* TestClock.adjust('10 seconds')
      const deep = yield* server.activity({ ...target, depth: 2 })

      expect(server.calls()).toHaveLength(7)
      expect(server.calls()[5]?.variables).toMatchObject({
        withComments: false,
        withReviews: false,
        withThreads: true,
        threadsAfter: 't5',
      })
      expect(server.calls()[6]?.variables).toEqual(firstActivityVariables)
      expect(deep).toMatchObject({
        _tag: 'Found',
        activity: { headSha: newHead, threadsTotalCount: 1, commentsTotalCount: 1 },
        fetchedAt: expect.objectContaining({ epochMilliseconds: Date.UTC(2026, 11, 13, 12, 0, 10) }),
      })
      if (deep._tag === 'Found') {
        expect(deep.activity.threads.map(({ id }) => id)).toEqual(['fresh'])
        expect(deep.activity.comments.map(({ id }) => id)).toEqual(['c-new'])
      }
    }),
  )

  it.effect('never serves a continued answer past 60 seconds from its oldest part, and reads the whole depth again then', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 12, 0, 0))
      const server = yield* activityServer(fiveThreadPages(openDetail.headSha, 6))
      yield* server.activity(target)
      expect(server.calls()).toHaveLength(5)

      server.answers.push(activityReplay({ comments: null, reviews: null, threads: { ids: ['t6'], total: 6 } }))
      yield* TestClock.adjust('30 seconds')
      const continued = yield* server.activity({ ...target, depth: 2 })
      expect(server.calls()).toHaveLength(6)
      expect(continued).toMatchObject({
        _tag: 'Found',
        fetchedAt: expect.objectContaining({ epochMilliseconds: Date.UTC(2026, 11, 13, 12, 0, 0) }),
      })

      yield* TestClock.adjust('29 seconds')
      yield* server.activity({ ...target, depth: 2 })
      expect(server.calls()).toHaveLength(6)

      yield* TestClock.adjust('1 second')
      server.answers.push(
        ...Array.from({ length: 10 }, (_, index) =>
          activityReplay({
            threads: { ids: [`n${index + 1}`], next: index < 9 ? `n${index + 1}` : null, total: 10 },
          }),
        ),
      )
      const fresh = yield* server.activity({ ...target, depth: 2 })
      expect(server.calls()).toHaveLength(16)
      expect(server.calls()[6]?.variables).toEqual(firstActivityVariables)
      expect(fresh).toMatchObject({
        _tag: 'Found',
        fetchedAt: expect.objectContaining({ epochMilliseconds: Date.UTC(2026, 11, 13, 12, 1, 0) }),
      })
      if (fresh._tag === 'Found') {
        expect(fresh.activity.threads.map(({ id }) => id)).toEqual(Array.from({ length: 10 }, (_, index) => `n${index + 1}`))
      }
    }),
  )
})
