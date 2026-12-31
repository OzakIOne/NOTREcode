import '../../support/no-network.ts'
import { describe, expect, it } from '@effect/vitest'
import { ResolutionError } from '@notrecode/kernel/errors'
import { Effect, Fiber, Option, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { ForgeHost } from '../../../src/domain/forge-repository.ts'
import type { ProjectRef } from '../../../src/domain/forge-repository.ts'
import { PullRequestTarget } from '../../../src/domain/pull-request-target.ts'
import { githubForgeLinks } from '../../support/forge-links-fixtures.ts'
import { makeInMemoryForgeStrategy } from '../../support/in-memory-forge-strategy.ts'
import {
  makePullRequestActivity,
  makePullRequestCheck,
  makePullRequestCommit,
  makePullRequestDetail,
  makePullRequestFile,
  makePullRequestListEntry,
  makePullRequestTarget,
  makePullRequestTimeline,
  makeRepositoryRef,
  makeReviewThread,
  makeTimelineCommit,
} from '../../support/pull-request-fixtures.ts'
import { ForgeRateLimits, makeForgeRateLimits } from '../../../src/server/forge/forge-rate-limits.ts'
import { codeHostMessage, CodeHostGuidance } from '../../../src/server/forge/code-host-guidance.ts'
import { makeForgeRegistry, makeLazyForgeRegistry, ForgeRegistry } from '../../../src/server/forge/forge-registry.ts'
import type { ForgeRegistryShape } from '../../../src/server/forge/forge-registry.ts'
import { ForgeRequestFailed, ForgeSignInRequired } from '../../../src/forge/forge.ts'
import type { ForgeStrategy } from '../../../src/forge/forge.ts'
import { ProjectDirectory } from '../../../src/server/projects/project-directory.ts'
import { Repositories } from '../../../src/server/repositories/repositories.ts'
import { makePullRequestDetails } from '../../../src/server/pull-requests/pull-request-details.ts'
import { makePullRequestList, PullRequestList } from '../../../src/server/pull-requests/pull-request-list.ts'
import { makeRefetchSignals, RefetchSignals } from '../../../src/server/pull-requests/refetch-signals.ts'

const octoRepo = makeRepositoryRef()
const project: ProjectRef = { path: '/work/octo-repo', name: 'octo-repo' }
const target = makePullRequestTarget(7)
const openDetail = makePullRequestDetail({ number: 7, title: 'Add the merge queue', checksState: 'pending' })

const makeHarness = (forges: ReadonlyArray<{ readonly strategy: ForgeStrategy }>, registryOverride?: ForgeRegistryShape) =>
  Effect.gen(function* () {
    const refetchSignals = yield* makeRefetchSignals
    const registry = registryOverride ?? makeForgeRegistry(forges.map(forge => forge.strategy))
    const pullRequestList = yield* makePullRequestList.pipe(
      Effect.provideService(Repositories, Repositories.of({ originOf: () => Effect.succeed(octoRepo) })),
      Effect.provideService(ForgeRegistry, registry),
      Effect.provideService(RefetchSignals, refetchSignals),
      Effect.provideService(ForgeRateLimits, yield* makeForgeRateLimits),
    )
    const service = yield* makePullRequestDetails.pipe(
      Effect.provideService(ForgeRegistry, registry),
      Effect.provideService(RefetchSignals, refetchSignals),
      Effect.provideService(PullRequestList, pullRequestList),
    )

    const nextSignals = (count: number) =>
      Effect.gen(function* () {
        const follower = yield* refetchSignals.signals.pipe(Stream.take(count), Stream.runCollect, Effect.forkScoped)
        yield* Effect.yieldNow

        return follower
      })
    const list = pullRequestList
      .list({})
      .pipe(Effect.provideService(ProjectDirectory, ProjectDirectory.of({ listProjects: Effect.succeed({ projects: [project], workingFolders: [] }) })))
    return { service, nextSignals, list }
  })

const forgeWith = (options: Partial<Parameters<typeof makeInMemoryForgeStrategy>[0]> = {}) =>
  makeInMemoryForgeStrategy({ viewer: 'ada', forgeName: 'Example forge', details: [openDetail], ...options })

describe('PullRequestDetails.detail', () => {
  it.effect('says the code hosts could not be read in the UnsupportedHost answer when the hosts read fails', () =>
    Effect.gen(function* () {
      const failure = new ResolutionError({
        operationId: 'prCockpit.forge.hosts',
        kind: 'UnknownOperation',
        involved: [],
        message: 'The host registry is away.',
      })
      const registry = makeLazyForgeRegistry(Effect.succeed([]), codeHostMessage(Effect.fail(failure), Effect.succeed(CodeHostGuidance.genericMessage)))
      const { service } = yield* makeHarness([], registry)

      expect(yield* service.detail(target)).toEqual({
        _tag: 'UnsupportedHost',
        host: 'github.com',
        message:
          'PR Cockpit could not read its code hosts: ResolutionError: The host registry is away. Check the plugins in Settings › Plugins, then select Refresh.',
      })
    }),
  )

  it.effect('answers the pull request in full, with the forge’s name and capabilities', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 12, 0, 0))
      const forge = forgeWith({ capabilities: { actions: ['merge'], mergeMethods: ['rebase'] } })
      const { service } = yield* makeHarness([forge])

      const output = yield* service.detail(target)

      expect(output).toEqual({
        _tag: 'Found',
        detail: openDetail,
        forgeName: 'Example forge',
        capabilities: { actions: ['merge'], mergeMethods: ['rebase'] },
        fileListLimit: 3000,
        links: githubForgeLinks,
        fetchedAt: expect.objectContaining({ epochMilliseconds: Date.UTC(2026, 11, 13, 12, 0, 0) }),
      })
      expect(forge.detailReads()).toEqual([target])
    }),
  )

  it.effect('answers each way a read can fail as an outcome: not found, sign-in required, a failed forge, an unsupported host', () =>
    Effect.gen(function* () {
      const host = ForgeHost.make('github.com')
      const missing = yield* makeHarness([forgeWith({ details: [] })])
      const signedOut = yield* makeHarness([
        forgeWith({ viewer: new ForgeSignInRequired({ host, reason: 'signed-out', message: 'Nobody is signed in.', hint: 'Run `gh auth login`.' }) }),
      ])
      const failing = yield* makeHarness([forgeWith({ viewer: new ForgeRequestFailed({ host, message: 'Example forge answered 502' }) })])
      const unsupported = PullRequestTarget.make({ ...target, host: ForgeHost.make('forge.example') })

      expect(yield* missing.service.detail(target)).toMatchObject({ _tag: 'NotFound', message: expect.stringContaining('github.com/octo-org/octo-repo#7') })
      expect(yield* signedOut.service.detail(target)).toEqual({
        _tag: 'SignInRequired',
        host: 'github.com',
        forgeName: 'Example forge',
        reason: 'signed-out',
        message: 'Nobody is signed in.',
        hint: 'Run `gh auth login`.',
      })
      expect(yield* failing.service.detail(target)).toEqual({
        _tag: 'ForgeRequestFailed',
        host: 'github.com',
        forgeName: 'Example forge',
        message: 'Example forge answered 502',
      })
      expect(yield* missing.service.detail(unsupported)).toEqual({
        _tag: 'UnsupportedHost',
        host: 'forge.example',
        message: 'No forge PR Cockpit knows serves forge.example',
      })
      expect(yield* missing.service.checks(unsupported)).toMatchObject({ _tag: 'UnsupportedHost' })
    }),
  )

  it.effect('shares an open pull request’s detail for 60 seconds, whatever case its repository is written in', () =>
    Effect.gen(function* () {
      const forge = forgeWith()
      const { service } = yield* makeHarness([forge])

      yield* service.detail(target)
      yield* service.detail(PullRequestTarget.make({ ...target, repository: 'Octo-Org/Octo-Repo' }))
      yield* TestClock.adjust('59 seconds')
      yield* service.detail(target)
      expect(forge.detailReads()).toHaveLength(1)

      yield* TestClock.adjust('2 seconds')
      yield* service.detail(target)
      expect(forge.detailReads()).toHaveLength(2)
    }),
  )

  it.effect('shares a merged pull request’s detail for 10 minutes', () =>
    Effect.gen(function* () {
      const forge = forgeWith({ details: [makePullRequestDetail({ number: 7, state: 'merged', mergedAt: '2026-12-12T10:00:00Z' })] })
      const { service } = yield* makeHarness([forge])

      yield* service.detail(target)
      yield* TestClock.adjust('9 minutes')
      yield* service.detail(target)
      expect(forge.detailReads()).toHaveLength(1)

      yield* TestClock.adjust('2 minutes')
      yield* service.detail(target)
      expect(forge.detailReads()).toHaveLength(2)
    }),
  )

  it.effect('never shares a failed read: the next read asks the forge again', () =>
    Effect.gen(function* () {
      const forge = forgeWith({ details: [] })
      const { service } = yield* makeHarness([forge])

      yield* service.detail(target)
      yield* service.detail(target)

      expect(forge.detailReads()).toHaveLength(2)
    }),
  )
})

describe('PullRequestDetails.checks', () => {
  it.effect('answers every check on the head commit with their rollup, shared for 15 seconds', () =>
    Effect.gen(function* () {
      const failing = makePullRequestCheck({ name: 'unit', status: 'failure' })
      const forge = forgeWith({ checks: [{ pullRequest: target, checks: [makePullRequestCheck(), failing] }] })
      const { service } = yield* makeHarness([forge])

      const output = yield* service.checks(target)
      yield* TestClock.adjust('14 seconds')
      yield* service.checks(target)

      expect(output).toMatchObject({ _tag: 'Found', checks: { headSha: openDetail.headSha, rollup: 'failing', checks: [makePullRequestCheck(), failing] } })
      expect(forge.checksReads()).toHaveLength(1)

      yield* TestClock.adjust('2 seconds')
      yield* service.checks(target)
      expect(forge.checksReads()).toHaveLength(2)
    }),
  )
})

describe('PullRequestDetails.invalidate', () => {
  it.effect('forgets one pull request’s detail and checks, and signals that pull request only', () =>
    Effect.gen(function* () {
      const other = makePullRequestDetail({ number: 8 })
      const forge = forgeWith({ details: [openDetail, other] })
      const harness = yield* makeHarness([forge])
      yield* harness.service.detail(target)
      yield* harness.service.checks(target)
      yield* harness.service.detail(makePullRequestTarget(8))
      const follower = yield* harness.nextSignals(1)

      const { invalidatedAt } = yield* harness.service.invalidate(Option.some(target))
      yield* harness.service.detail(target)
      yield* harness.service.checks(target)
      yield* harness.service.detail(makePullRequestTarget(8))

      expect(forge.detailReads().map(read => read.number)).toEqual([7, 8, 7])
      expect(forge.checksReads()).toHaveLength(2)
      expect(yield* Fiber.join(follower)).toEqual([{ reason: 'invalidated', at: invalidatedAt, pullRequest: target }])
    }),
  )

  it.effect('forgets every shared answer, the list’s included, and signals everything, when no pull request is named', () =>
    Effect.gen(function* () {
      const forge = forgeWith({ pullRequests: [makePullRequestListEntry({ number: 7 })] })
      const harness = yield* makeHarness([forge])
      yield* harness.list
      yield* harness.service.detail(target)
      const follower = yield* harness.nextSignals(1)

      const { invalidatedAt } = yield* harness.service.invalidate(Option.none())
      yield* harness.list
      yield* harness.service.detail(target)

      expect(forge.searches()).toHaveLength(2)
      expect(forge.detailReads()).toHaveLength(2)
      expect(yield* Fiber.join(follower)).toEqual([{ reason: 'invalidated', at: invalidatedAt }])
    }),
  )
})

describe('PullRequestDetails.files', () => {
  it.effect('answers the changed files, shared for 60 seconds and read again once the pull request is seen to change', () =>
    Effect.gen(function* () {
      const file = makePullRequestFile()
      const forge = forgeWith({ files: [{ pullRequest: target, files: [file] }] })
      const { service } = yield* makeHarness([forge])
      yield* service.detail(target)

      expect(yield* service.files(target)).toMatchObject({ _tag: 'Found', files: { files: [file], truncated: false } })
      yield* service.files(target)
      expect(forge.filesReads()).toHaveLength(1)

      yield* TestClock.adjust('61 seconds')
      yield* service.files(target)
      expect(forge.filesReads()).toHaveLength(2)

      forge.updateDetail({ ...openDetail, headSha: '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567' })
      yield* service.detail(target)
      yield* service.files(target)
      expect(forge.filesReads()).toHaveLength(3)

      yield* service.invalidate(Option.some(target))
      yield* service.files(target)
      expect(forge.filesReads()).toHaveLength(4)
    }),
  )

  it.effect('drops the cached files of the old base when a fresh detail names another base', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 12, 0, 0))
      const file = makePullRequestFile()
      const forge = forgeWith({ files: [{ pullRequest: target, files: [file] }] })
      const { service } = yield* makeHarness([forge])
      yield* service.detail(target)
      yield* TestClock.adjust('50 seconds')
      yield* service.files(target)
      expect(forge.filesReads()).toHaveLength(1)

      forge.updateDetail({ ...openDetail, baseBranch: 'develop' })
      yield* TestClock.adjust('11 seconds')
      yield* service.detail(target)
      yield* service.files(target)
      expect(forge.filesReads()).toHaveLength(2)
    }),
  )

  it.effect('reads a later page against its shown head, answers HeadMoved for another head and caches each page apart', () =>
    Effect.gen(function* () {
      const pushed = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567'
      const files = Array.from({ length: 30 }, (_, index) => makePullRequestFile({ path: `f${index}.ts` }))
      const forge = forgeWith({ files: [{ pullRequest: target, files }] })
      const { service } = yield* makeHarness([forge])

      expect(yield* service.files(target)).toMatchObject({ _tag: 'Found', files: { files, truncated: false } })
      expect(yield* service.files({ ...target, page: 4, expectedHeadSha: openDetail.headSha })).toMatchObject({
        _tag: 'Found',
        files: { files: [], truncated: false },
      })
      yield* service.files({ ...target, page: 4, expectedHeadSha: openDetail.headSha })
      expect(forge.filesReads()).toHaveLength(2)

      forge.updateDetail({ ...openDetail, headSha: pushed })
      const moved = yield* service.files({ ...target, page: 5, expectedHeadSha: openDetail.headSha })
      expect(moved).toMatchObject({ _tag: 'HeadMoved', headSha: pushed })
      expect(moved).toHaveProperty('fetchedAt')
    }),
  )

  it.effect('answers a missing pull request and an unsupported host as outcomes', () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness([forgeWith({ details: [] })])

      expect(yield* service.files(target)).toMatchObject({ _tag: 'NotFound' })
      expect(yield* service.files(PullRequestTarget.make({ ...target, host: ForgeHost.make('forge.example') }))).toMatchObject({ _tag: 'UnsupportedHost' })
    }),
  )
})

describe('PullRequestDetails.commits', () => {
  const olderSha = '1234567890abcdef1234567890abcdef12345678'

  it.effect('answers the commits shared for 60 seconds, and drops them when the pull request changed or is refreshed', () =>
    Effect.gen(function* () {
      const older = makePullRequestCommit({ sha: olderSha, message: 'Earlier commit' })
      const newer = makePullRequestCommit()
      const forge = forgeWith({ commits: [{ pullRequest: target, commits: [older, newer] }] })
      const { service } = yield* makeHarness([forge])

      const first = yield* service.commits(target)
      yield* service.detail(target)
      yield* service.commits(target)

      expect(first).toMatchObject({
        _tag: 'Found',
        commits: { headSha: openDetail.headSha, commits: [older, newer], truncated: false },
      })
      expect(first).toHaveProperty('fetchedAt')
      expect(forge.commitsReads()).toHaveLength(1)

      yield* TestClock.adjust('59 seconds')
      yield* service.commits(target)
      expect(forge.commitsReads()).toHaveLength(1)

      yield* TestClock.adjust('2 seconds')
      yield* service.commits(target)
      expect(forge.commitsReads()).toHaveLength(2)

      const pushed = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567'
      forge.updateDetail({ ...openDetail, headSha: pushed })
      yield* service.detail(target)
      expect(yield* service.commits(target)).toMatchObject({ _tag: 'Found', commits: { headSha: pushed } })
      expect(forge.commitsReads()).toHaveLength(3)

      yield* service.invalidate(Option.some(target))
      expect(yield* service.commits(target)).toMatchObject({ _tag: 'Found', commits: { headSha: pushed } })
      expect(forge.commitsReads()).toHaveLength(4)
    }),
  )

  it.effect('does not keep failed commits reads, and answers an unsupported host', () =>
    Effect.gen(function* () {
      const forge = forgeWith({ details: [] })
      const { service } = yield* makeHarness([forge])

      expect(yield* service.commits(target)).toMatchObject({ _tag: 'NotFound' })
      expect(yield* service.commits(target)).toMatchObject({ _tag: 'NotFound' })
      expect(forge.commitsReads()).toHaveLength(2)
      expect(yield* service.commits(PullRequestTarget.make({ ...target, host: ForgeHost.make('forge.example') }))).toEqual({
        _tag: 'UnsupportedHost',
        host: 'forge.example',
        message: 'No forge PR Cockpit knows serves forge.example',
      })
    }),
  )
})

describe('PullRequestDetails.commitFiles', () => {
  const olderSha = '1234567890abcdef1234567890abcdef12345678'

  it.effect('answers one commit’s files shared for 60 seconds, keeps them on a new push, and drops them on an explicit refresh', () =>
    Effect.gen(function* () {
      const file = makePullRequestFile()
      const commit = { ...makePullRequestCommit(), parentSha: olderSha, files: [file] }
      const forge = forgeWith({ commits: [{ pullRequest: target, commits: [commit] }] })
      const { service } = yield* makeHarness([forge])
      const input = { pullRequest: target, sha: commit.sha }

      const first = yield* service.commitFiles(input)
      yield* service.detail(target)
      yield* service.commitFiles(input)

      expect(first).toMatchObject({
        _tag: 'Found',
        commitFiles: { sha: commit.sha, parentSha: olderSha, isMerge: false, files: [file], truncated: false },
      })
      expect(first).toHaveProperty('fetchedAt')
      expect(forge.commitFilesReads()).toHaveLength(1)

      yield* TestClock.adjust('59 seconds')
      yield* service.commitFiles(input)
      expect(forge.commitFilesReads()).toHaveLength(1)

      yield* TestClock.adjust('2 seconds')
      yield* service.commitFiles(input)
      expect(forge.commitFilesReads()).toHaveLength(2)

      forge.updateDetail({ ...openDetail, headSha: '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567' })
      yield* service.detail(target)
      expect(yield* service.commitFiles(input)).toMatchObject({ _tag: 'Found', commitFiles: { sha: commit.sha } })
      expect(forge.commitFilesReads()).toHaveLength(2)

      yield* service.invalidate(Option.some(target))
      yield* service.commitFiles(input)
      expect(forge.commitFilesReads()).toHaveLength(3)

      yield* service.invalidate(Option.none())
      yield* service.commitFiles(input)
      expect(forge.commitFilesReads()).toHaveLength(4)
    }),
  )

  it.effect('caches a later page of commit files apart from the first read', () =>
    Effect.gen(function* () {
      const commit = { ...makePullRequestCommit(), parentSha: olderSha, files: [makePullRequestFile()] }
      const forge = forgeWith({ commits: [{ pullRequest: target, commits: [commit] }] })
      const { service } = yield* makeHarness([forge])

      expect(yield* service.commitFiles({ pullRequest: target, sha: commit.sha })).toMatchObject({ _tag: 'Found' })
      expect(yield* service.commitFiles({ pullRequest: target, sha: commit.sha, page: 4 })).toMatchObject({
        _tag: 'Found',
        commitFiles: { sha: commit.sha, files: [], truncated: false },
      })
      yield* service.commitFiles({ pullRequest: target, sha: commit.sha, page: 4 })
      expect(forge.commitFilesReads()).toHaveLength(2)
    }),
  )

  it.effect('answers commit not found as its own outcome, keeps pull request not found apart, and does not keep failures', () =>
    Effect.gen(function* () {
      const commit = makePullRequestCommit()
      const forge = forgeWith({ commits: [{ pullRequest: target, commits: [commit] }] })
      const { service } = yield* makeHarness([forge])
      const missingSha = 'ffffffffffffffffffffffffffffffffffffffff'

      const missingCommit = yield* service.commitFiles({ pullRequest: target, sha: missingSha })
      expect(missingCommit).toMatchObject({ _tag: 'CommitNotFound', message: expect.stringContaining('no commit') })
      yield* service.commitFiles({ pullRequest: target, sha: missingSha })
      expect(forge.commitFilesReads()).toHaveLength(2)

      expect(yield* service.commitFiles({ pullRequest: makePullRequestTarget(99), sha: missingSha })).toMatchObject({ _tag: 'NotFound' })
      expect(
        yield* service.commitFiles({
          pullRequest: PullRequestTarget.make({ ...target, host: ForgeHost.make('forge.example') }),
          sha: missingSha,
        }),
      ).toEqual({
        _tag: 'UnsupportedHost',
        host: 'forge.example',
        message: 'No forge PR Cockpit knows serves forge.example',
      })
    }),
  )
})

describe('PullRequestDetails consistency signals', () => {
  it.effect('signals a pull request changed, and has the list read the forge again, when a fresh detail differs from the last', () =>
    Effect.gen(function* () {
      const forge = forgeWith({ pullRequests: [makePullRequestListEntry({ number: 7 })] })
      const harness = yield* makeHarness([forge])
      yield* harness.service.detail(target)
      yield* harness.list
      const follower = yield* harness.nextSignals(2)

      forge.updateDetail({ ...openDetail, checksState: 'failing' })
      yield* harness.service.invalidate(Option.some(target))
      yield* harness.service.detail(target)
      yield* harness.list

      expect(yield* Fiber.join(follower)).toEqual([
        { reason: 'invalidated', at: expect.anything(), pullRequest: target },
        { reason: 'pull-request-changed', at: expect.anything(), pullRequest: target },
      ])
      expect(forge.searches()).toHaveLength(2)
    }),
  )

  it.effect('signals nothing on a first read, nor when a fresh read finds the same facts', () =>
    Effect.gen(function* () {
      const forge = forgeWith()
      const harness = yield* makeHarness([forge])
      const follower = yield* harness.nextSignals(1)

      yield* harness.service.detail(target)
      yield* TestClock.adjust('61 seconds')
      yield* harness.service.detail(target)
      yield* harness.service.invalidate(Option.some(target))

      expect(yield* Fiber.join(follower)).toEqual([expect.objectContaining({ reason: 'invalidated' })])
    }),
  )

  it.effect('signals a pull request changed when its checks roll up differently than at the last read', () =>
    Effect.gen(function* () {
      const forge = forgeWith({ checks: [{ pullRequest: target, checks: [makePullRequestCheck({ status: 'pending' })] }] })
      const harness = yield* makeHarness([forge])
      yield* harness.service.checks(target)
      const follower = yield* harness.nextSignals(1)

      forge.updateChecks(target, [makePullRequestCheck({ status: 'success' })])
      yield* TestClock.adjust('16 seconds')
      yield* harness.service.checks(target)

      expect(yield* Fiber.join(follower)).toEqual([{ reason: 'pull-request-changed', at: expect.anything(), pullRequest: target }])
    }),
  )
})

describe('PullRequestDetails.timeline', () => {
  it.effect('answers the newest events and an earlier page, shared for 60 seconds, and drops them when the pull request changed or is refreshed', () =>
    Effect.gen(function* () {
      const newest = makePullRequestTimeline({
        events: [makeTimelineCommit({ id: 'c2', committedAt: '2026-12-12T09:00:00Z' })],
        hasEarlier: true,
        earlierCursor: 'cursor-1',
      })
      const older = makePullRequestTimeline({
        events: [makeTimelineCommit({ id: 'c1', committedAt: '2026-12-11T09:00:00Z' })],
      })
      const forge = forgeWith({
        timelines: [{ pullRequest: target, timeline: before => (before === null ? newest : older) }],
      })
      const { service } = yield* makeHarness([forge])

      const first = yield* service.timeline({ pullRequest: target, before: null })
      yield* service.detail(target)
      yield* service.timeline({ pullRequest: target, before: null })

      expect(first).toMatchObject({ _tag: 'Found', timeline: newest })
      expect(first).toHaveProperty('fetchedAt')
      expect(yield* service.timeline({ pullRequest: target, before: 'cursor-1' })).toMatchObject({ _tag: 'Found', timeline: older })
      expect(forge.timelineReads().map(read => read.before)).toEqual([null, 'cursor-1'])
      expect(forge.commitsReads()).toEqual([])

      yield* TestClock.adjust('59 seconds')
      yield* service.timeline({ pullRequest: target, before: null })
      expect(forge.timelineReads()).toHaveLength(2)

      yield* TestClock.adjust('2 seconds')
      yield* service.timeline({ pullRequest: target, before: null })
      expect(forge.timelineReads()).toHaveLength(3)

      const pushed = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567'
      forge.updateDetail({ ...openDetail, headSha: pushed })
      yield* service.detail(target)
      yield* service.timeline({ pullRequest: target, before: null })
      expect(forge.timelineReads()).toHaveLength(4)

      yield* service.invalidate(Option.some(target))
      yield* service.timeline({ pullRequest: target, before: 'cursor-1' })
      expect(forge.timelineReads()).toHaveLength(5)
    }),
  )

  it.effect('does not keep a failed timeline read, answers an unsupported host, and names a missing pull request', () =>
    Effect.gen(function* () {
      const failing = forgeWith({
        failTimeline: () => new ForgeRequestFailed({ host: ForgeHost.make('github.com'), message: 'answered 502' }),
      })
      const { service } = yield* makeHarness([failing])

      expect(yield* service.timeline({ pullRequest: target, before: null })).toMatchObject({
        _tag: 'ForgeRequestFailed',
        host: 'github.com',
        forgeName: 'Example forge',
        message: 'answered 502',
      })
      yield* service.timeline({ pullRequest: target, before: null })
      expect(failing.timelineReads()).toHaveLength(2)
      expect(yield* service.timeline({ pullRequest: PullRequestTarget.make({ ...target, host: ForgeHost.make('forge.example') }), before: null })).toEqual({
        _tag: 'UnsupportedHost',
        host: 'forge.example',
        message: 'No forge PR Cockpit knows serves forge.example',
      })
      const missing = yield* makeHarness([forgeWith({ details: [] })])
      expect(yield* missing.service.timeline({ pullRequest: target, before: null })).toMatchObject({ _tag: 'NotFound' })
    }),
  )
})

describe('PullRequestDetails.activity', () => {
  it.effect('drops every depth of the conversation on invalidation and on a pull request change, whatever the repository case', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 12, 0, 0))
      const forge = forgeWith({
        activities: [
          {
            pullRequest: target,
            activity: makePullRequestActivity({
              threads: [makeReviewThread()],
              truncated: true,
              threadsTruncated: true,
              threadsTotalCount: 2,
            }),
          },
        ],
      })
      const { service } = yield* makeHarness([forge])

      yield* service.activity(target)
      yield* service.activity({ ...target, depth: 2 })
      yield* service.activity({ ...target, depth: 2 })
      expect(forge.activityRequests().map(entry => [entry.depth, entry.continued])).toEqual([
        [1, false],
        [2, true],
      ])

      yield* service.invalidate(Option.some(PullRequestTarget.make({ ...target, repository: 'Octo-Org/Octo-Repo' })))
      yield* service.activity(target)
      yield* service.activity({ ...target, depth: 2 })
      expect(forge.activityReads()).toHaveLength(4)

      yield* service.detail(target)
      forge.updateDetail({ ...openDetail, headSha: '1234567890abcdef1234567890abcdef12345678' })
      yield* service.readFreshDetail(target)
      yield* service.activity(target)
      yield* service.activity({ ...target, depth: 2 })
      expect(forge.activityReads()).toHaveLength(6)
    }),
  )
})
