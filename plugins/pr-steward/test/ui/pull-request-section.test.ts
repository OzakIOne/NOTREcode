// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { GenerationInfo } from '@notrecode/kernel/kernel-service'
import { UiContribution } from '@notrecode/runtime-contracts/ui-contribution'
import { IslandEvents } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, type Layer, Option, Queue, Ref, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import type { PrState, StewardConfig, StewardStatus } from '../../src/contracts.ts'
import pullRequestSectionIsland, {
  CheckNow,
  liveSection,
  PullRequestSection,
  PullRequestSectionMessage as Message,
  PullRequestSectionNoDeps,
  ReadOpening,
  readSection,
  WatchNow,
} from '../../src/ui/pull-request-section.ts'
import { pullRequestSection } from '../../src/ui-metadata.ts'

/**
 * The PR steward section under a pull request in its detail panel (`pull-request.sections`): what `prSteward.status`
 * knows of this repository's pull request, with Check now and Watch running the steward's own operations.
 *
 * The slot carries a repository root and a pull request number as text; the steward is keyed by `owner/name#number`.
 * The section resolves the repository through `vcs.pullRequest.overview`'s slug and matches the steward on repository and
 * number, never on the number alone. A watch needs a thread (`prSteward.watch` takes a threadId the slot does not
 * carry): a stopped steward resumes with its recorded config, while an unwatched pull request shows the command to
 * start one from a thread instead of guessing one.
 */

const root = '/home/doop/app'
const number = 12
const now = 1_765_000_000_000
const pass = Effect.repeat(TestClock.adjust('50 millis'), { times: 20 })

/** Runs one command of the section over a fake connection. */
const ran = <Out, Self>(command: Effect.Effect<Out, never, unknown>, layer: Layer.Layer<Self, never, KernelClient>, client: KernelClient['Service']) =>
  // SAFETY: the command type names the page framework; the section's commands read only the kernel client.
  (command as Effect.Effect<Out, never, Self>).pipe(Effect.provide(layer), Effect.provideService(KernelClient, client))

const config: StewardConfig = { repo: 'doop/app', number, threadId: 'thread-login' }
const pr: PrState = {
  state: 'OPEN',
  title: 'Fix the login flow',
  url: 'https://github.com/doop/app/pull/12',
  review: 'CHANGES_REQUESTED',
  mergeState: 'BEHIND',
  head: 'abcdef1234567890',
  checks: 'failing',
  failingChecks: ['lint'],
  feedback: 2,
}

const steward = (over: Partial<StewardStatus> = {}): StewardStatus => ({
  id: `${config.repo}#${number}`,
  config,
  phase: 'watching',
  pr,
  summary: 'PR doop/app#12 "Fix the login flow": OPEN · review CHANGES_REQUESTED · checks failing (lint) · behind base · 2 feedback · watching',
  triggerIds: ['pr-steward-doop-app-12'],
  lastCheckedAt: now - 120_000,
  actions: [{ at: now - 120_000, kind: 'woke-agent', detail: 'failing checks: lint' }],
  ...over,
})

const noToken = {
  _tag: 'PullRequestRefused',
  message: 'Pull requests need a GitHub token: this installation configures no forge token reference.',
  hint: 'Turn it on with `notre config set workspace.pullRequests.github.secret secret:GITHUB` (the alias, never the token itself), then retry.',
  reason: 'noToken',
}

interface FakeOptions {
  readonly slug?: string
  readonly slugError?: unknown
  readonly stewards?: ReadonlyArray<StewardStatus>
  readonly listError?: unknown
  readonly status?: StewardStatus | null
  readonly statusError?: unknown
  readonly check?: StewardStatus
  readonly checkError?: unknown
  readonly watch?: StewardStatus
  readonly watchError?: unknown
  readonly configChanges?: Stream.Stream<Schema.Json>
  readonly generations?: Stream.Stream<GenerationInfo>
  readonly asked?: Array<string>
  readonly inputs?: Array<unknown>
}

/** One page connection answering the four operations the section calls; every other call fails the test. */
const clientOf = (options: FakeOptions = {}) => {
  const asked = options.asked ?? []
  const inputs = options.inputs ?? []
  const client = KernelClient.of({
    participant: { id: 'alice', kind: 'human' },
    invoke: (operation, input) =>
      Effect.gen(function* () {
        asked.push(operation.id)
        inputs.push(input)
        const fail = (error: unknown) => Effect.fail(error as never)
        switch (operation.id) {
          case 'vcs.pullRequest.overview':
            if (options.slugError !== undefined) return yield* fail(options.slugError)
            return yield* Schema.decodeUnknownEffect(operation.output)({ root, readAt: now, slug: options.slug ?? config.repo, rows: [] }).pipe(Effect.orDie)
          case 'prSteward.list':
            if (options.listError !== undefined) return yield* fail(options.listError)
            return yield* Schema.decodeUnknownEffect(operation.output)(options.stewards ?? []).pipe(Effect.orDie)
          case 'prSteward.status':
            if (options.statusError !== undefined) return yield* fail(options.statusError)
            if (options.status === undefined || options.status === null)
              return yield* fail({
                _tag: 'StewardNotFound',
                id: `${config.repo}#${number}`,
                message: 'no PR steward; start one with prSteward.watch',
                hint: 'List stewards with prSteward.list, or start one with prSteward.watch.',
              })
            return yield* Schema.decodeUnknownEffect(operation.output)(options.status).pipe(Effect.orDie)
          case 'prSteward.check':
            if (options.checkError !== undefined) return yield* fail(options.checkError)
            return yield* Schema.decodeUnknownEffect(operation.output)(options.check ?? steward()).pipe(Effect.orDie)
          case 'prSteward.watch':
            if (options.watchError !== undefined) return yield* fail(options.watchError)
            return yield* Schema.decodeUnknownEffect(operation.output)(options.watch ?? steward()).pipe(Effect.orDie)
          default:
            return yield* Effect.die(new Error(`unexpected operation ${operation.id}`))
        }
      }),
    invokeById: () => Effect.die(new Error('invokeById is not used')),
    stream: operation => (operation.id === 'config.changes' ? (options.configChanges ?? Stream.never) : Stream.never) as never,
    generations: options.generations ?? Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

  return { client, asked, inputs }
}

const opened = (input: { readonly root?: string; readonly number?: number } = {}) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(PullRequestSectionNoDeps, {})
    s.resolve(
      ReadOpening,
      input.root === undefined || input.number === undefined ? Message.Hidden() : Message.Opened({ root: input.root, number: input.number }),
    )

    return s
  })

const valid = (input: { readonly root?: string; readonly number?: number } = {}) => opened({ root: input.root ?? root, number: input.number ?? number })

const loaded = (status: StewardStatus, at = now) =>
  Effect.gen(function* () {
    const s = yield* valid()
    s.subscription(Subscription.keyOf('steward', [root, number, 0]), Message.Loaded({ root, number, slug: config.repo, status, readAt: at, now: at }))

    return s
  })

describe('the PR steward section', () => {
  it('is pr-steward’s slot item under the pull request detail, requiring every operation it calls', () => {
    assert.deepInclude(pullRequestSection, {
      _tag: 'SlotItem',
      plugin: 'pr-steward',
      slot: 'pull-request.sections',
      id: 'pr-steward.section',
      title: 'PR steward',
    })
    assert.deepStrictEqual(pullRequestSection.source, { _tag: 'Island', module: '@notrecode/pr-steward/ui/pull-request-section' })
    assert.sameMembers(
      [...(pullRequestSection.requires ?? [])],
      ['prSteward.list', 'prSteward.status', 'prSteward.check', 'prSteward.watch', 'vcs.pullRequest.overview'],
    )
    assert.isTrue(Schema.is(UiContribution)(pullRequestSection))
    assert.strictEqual(pullRequestSectionIsland.component, PullRequestSection)
    assert.strictEqual(pullRequestSectionIsland.events, IslandEvents)
  })

  it.effect('resolves the repository of the root, matches its steward on repository and number, then reads the status', () =>
    Effect.gen(function* () {
      const matching = steward({ config: { repo: 'Doop/App', number, threadId: 'thread-login' }, id: 'Doop/App#12', summary: 'matched' })
      const otherRepo = steward({ config: { repo: 'doop/other', number, threadId: 'thread-x' }, id: 'doop/other#12' })
      const otherNumber = steward({ config: { ...config, number: 13 }, id: 'doop/app#13' })
      const { client, asked, inputs } = clientOf({ slug: 'doop/app', stewards: [otherRepo, otherNumber, matching], status: matching })
      const message = yield* readSection(root, number).pipe(Effect.provideService(KernelClient, client))
      assert.strictEqual(message._tag, 'Loaded')
      assert.strictEqual(message._tag === 'Loaded' ? message.status.id : '', 'Doop/App#12')
      assert.deepStrictEqual(asked, ['vcs.pullRequest.overview', 'prSteward.list', 'prSteward.status'])
      assert.deepStrictEqual(inputs[0], { root, state: 'open', maxAge: 60_000 })
      assert.deepStrictEqual(inputs[1], {})
      assert.deepStrictEqual(inputs[2], { id: 'Doop/App#12' })
    }),
  )

  it.effect('is not watched when only another repository or another pull request number has a steward', () =>
    Effect.gen(function* () {
      const stewards = [
        steward({ config: { repo: 'doop/other', number, threadId: 'thread-x' }, id: 'doop/other#12' }),
        steward({ config: { ...config, number: 13 }, id: 'doop/app#13' }),
      ]
      const { client, asked } = clientOf({ slug: 'doop/app', stewards })
      const message = yield* readSection(root, number).pipe(Effect.provideService(KernelClient, client))
      assert.strictEqual(message._tag, 'NotWatched')
      assert.deepStrictEqual(asked, ['vcs.pullRequest.overview', 'prSteward.list'])
    }),
  )

  it.effect('a refused read tells what happened and its one next step, and never says the pull request is unwatched', () =>
    Effect.gen(function* () {
      const { client } = clientOf({ slugError: noToken })
      const first = yield* Stream.runHead(liveSection(root, number)).pipe(Effect.provideService(KernelClient, client))
      assert.isTrue(Option.isSome(first))
      const message = Option.getOrUndefined(first)
      assert.strictEqual(message?._tag, 'Failed')
      const text = message?._tag === 'Failed' ? message.message : ''
      assert.include(text, 'Pull requests need a GitHub token')
      assert.include(text, 'notre config set workspace.pullRequests.github.secret secret:GITHUB')
    }),
  )

  it.effect('a failed prSteward.status read is a failure, not no steward', () =>
    Effect.gen(function* () {
      const { client } = clientOf({
        slug: 'doop/app',
        stewards: [steward()],
        statusError: {
          _tag: 'StewardStorageFailed',
          message: 'the database is locked',
          hint: 'Check that the NOTREcode database under NOTRECODE_HOME is writable.',
        },
      })
      const first = yield* Stream.runHead(liveSection(root, number)).pipe(Effect.provideService(KernelClient, client))
      const message = Option.getOrUndefined(first)
      assert.strictEqual(message?._tag, 'Failed')
      const text = message?._tag === 'Failed' ? message.message : ''
      assert.include(text, 'the database is locked')
      assert.include(text, 'NOTRECODE_HOME is writable')
    }),
  )

  it.effect('follows plugin reloads and pr-steward setting changes, and never polls on a timer', () =>
    Effect.gen(function* () {
      const generations = yield* Queue.unbounded<GenerationInfo>()
      const configChanges = yield* Queue.unbounded<Schema.Json>()
      const { client, asked } = clientOf({
        slug: 'doop/app',
        stewards: [steward()],
        status: steward(),
        generations: Stream.fromQueue(generations),
        configChanges: Stream.fromQueue(configChanges),
      })
      const seen = yield* Ref.make<Array<typeof Message.Type>>([])
      yield* liveSection(root, number).pipe(
        Stream.runForEach(message => Ref.update(seen, list => [...list, message])),
        Effect.provideService(KernelClient, client),
        Effect.forkChild,
      )
      yield* pass
      assert.deepStrictEqual(
        (yield* Ref.get(seen)).map(message => message._tag),
        ['Loaded'],
      )
      const reads = () => asked.filter(id => id === 'vcs.pullRequest.overview').length
      assert.strictEqual(reads(), 1)

      yield* TestClock.adjust('60 seconds')
      yield* pass
      assert.strictEqual(reads(), 1, 'no timer polling')

      yield* Queue.offer(configChanges, { key: 'agent.model', scope: 'installation', value: 'x' })
      yield* pass
      assert.strictEqual(reads(), 1, 'another setting is no change of this section')

      yield* Queue.offer(configChanges, { key: 'plugins.builtin.pr-steward.config.every', scope: 'installation', value: '5m' })
      yield* pass
      assert.strictEqual(reads(), 2, 'a pr-steward setting change reads again')

      yield* Queue.offer(generations, { id: 1, identity: 'g1', plugins: [], changes: { added: [], removed: [], changed: [] }, diagnostics: [] })
      yield* pass
      yield* Queue.offer(generations, { id: 2, identity: 'g2', plugins: [], changes: { added: [], removed: [], changed: [] }, diagnostics: [] })
      yield* pass
      assert.strictEqual(reads(), 3, 'a plugin reload reads again')
    }),
  )

  it.effect('Check now calls prSteward.check with the steward id and reports a failure it refuses', () =>
    Effect.gen(function* () {
      const fresh = steward({ summary: 'fresh' })
      const ok = clientOf({ check: fresh })
      const checked = yield* ran(
        CheckNow.use(run => run({ id: steward().id })),
        CheckNow.layer,
        ok.client,
      )
      assert.strictEqual(checked._tag, 'Checked')
      assert.deepStrictEqual(ok.asked, ['prSteward.check'])
      assert.deepStrictEqual(ok.inputs[0], { id: steward().id })

      const failing = clientOf({
        checkError: { _tag: 'GhFailed', message: 'gh pr view failed', hint: 'Install gh and run `gh auth login`.', command: 'gh pr view' },
      })
      const failed = yield* ran(
        CheckNow.use(run => run({ id: steward().id })),
        CheckNow.layer,
        failing.client,
      )
      assert.strictEqual(failed._tag, 'ActionFailed')
      assert.include(failed._tag === 'ActionFailed' ? failed.message : '', 'gh auth login')
    }),
  )

  it.effect('Watch resumes a stopped steward with its recorded config (its thread included)', () =>
    Effect.gen(function* () {
      const resumed = steward({ phase: 'watching' })
      const ok = clientOf({ watch: resumed })
      const watched = yield* ran(
        WatchNow.use(run => run({ config })),
        WatchNow.layer,
        ok.client,
      )
      assert.strictEqual(watched._tag, 'Watched')
      assert.deepStrictEqual(ok.asked, ['prSteward.watch'])
      assert.deepStrictEqual(ok.inputs[0], config)

      const failing = clientOf({
        watchError: { _tag: 'GhFailed', message: 'gh pr view failed', hint: 'Install gh and run `gh auth login`.', command: 'gh pr view' },
      })
      const failed = yield* ran(
        WatchNow.use(run => run({ config })),
        WatchNow.layer,
        failing.client,
      )
      assert.strictEqual(failed._tag, 'ActionFailed')
      assert.include(failed._tag === 'ActionFailed' ? failed.message : '', 'gh auth login')
    }),
  )

  it.effect('draws nothing until the slot gives a valid root and number, and says what it waits for before the first answer', () =>
    Effect.gen(function* () {
      const hidden = yield* opened()
      hidden.expect(Locator.attr('data-pr-steward-section', 'hidden')).toExist()
      hidden.expect(Locator.attr('data-pr-steward-summary')).toBeAbsent()

      const loading = yield* valid()
      loading.expect(Locator.attr('data-pr-steward-section', 'loading')).toExist()
      loading.expect(Locator.attr('data-pr-steward-loading')).toHaveText('Checking the PR steward…')
      loading.expect(Locator.text('Not watched')).toBeAbsent()
    }),
  )

  it.effect('shows what prSteward.status knows: phase, summary, last check and recent actions', () =>
    Effect.gen(function* () {
      const s = yield* loaded(steward())
      s.expect(Locator.attr('data-pr-steward-section', 'watched')).toExist()
      s.expect(Locator.attr('data-pr-steward-phase', 'watching')).toHaveText('Watching')
      s.expect(Locator.attr('data-pr-steward-summary')).toHaveText(steward().summary)
      s.expect(Locator.attr('data-pr-steward-checked')).toHaveText('Checked 2m ago')
      s.expect(Locator.attr('data-pr-steward-action-item')).toHaveText(/failing checks: lint/u)
      s.expect(HtmlLocator.role('button', { name: 'Check now' })).toExist()
      s.expect(HtmlLocator.role('button', { name: 'Watch' })).toBeAbsent()
    }),
  )

  it.effect('says Never checked for a steward that has not checked yet, never 0', () =>
    Effect.gen(function* () {
      const fresh = steward({ pr: null, lastCheckedAt: null, actions: [], summary: 'PR doop/app#12: not checked yet · watching' })
      const s = yield* loaded(fresh)
      s.expect(Locator.attr('data-pr-steward-checked')).toHaveText('Never checked')
      s.expect(Locator.attr('data-pr-steward-summary')).toHaveText('PR doop/app#12: not checked yet · watching')
    }),
  )

  it.effect('Check now runs prSteward.check, shows the fresh status and keeps the old one when the check fails', () =>
    Effect.gen(function* () {
      const s = yield* loaded(steward())
      const check = HtmlLocator.role('button', { name: 'Check now' })
      s.click(check).expectExact(CheckNow.make({ id: steward().id }))
      s.expect(HtmlLocator.role('button', { name: 'Checking…' })).toBeDisabled()
      const fresh = steward({ lastCheckedAt: now + 60_000, summary: 'PR doop/app#12 "Fix the login flow": OPEN · checks passing · watching', actions: [] })
      s.resolve(CheckNow, Message.Checked({ status: fresh, now: now + 60_000 }))
      s.expect(Locator.attr('data-pr-steward-summary')).toHaveText(fresh.summary)
      s.expect(Locator.attr('data-pr-steward-checked')).toHaveText('Checked just now')

      s.click(HtmlLocator.role('button', { name: 'Check now' })).resolve(CheckNow, Message.ActionFailed({ message: 'gh pr view failed — run gh auth login' }))
      s.expect(Locator.attr('data-pr-steward-error')).toHaveText('gh pr view failed — run gh auth login')
      s.expect(Locator.attr('data-pr-steward-summary')).toHaveText(fresh.summary)
      s.expect(HtmlLocator.role('button', { name: 'Check now' })).toExist()
    }),
  )

  it.effect('a stopped steward offers Watch, which resumes it with its recorded thread', () =>
    Effect.gen(function* () {
      const stopped = steward({ phase: 'stopped', summary: 'PR doop/app#12 "Fix the login flow": OPEN · paused' })
      const s = yield* loaded(stopped)
      s.expect(HtmlLocator.role('button', { name: 'Check now' })).toBeAbsent()
      s.click(HtmlLocator.role('button', { name: 'Watch' })).expectExact(WatchNow.make({ config: stopped.config }))
      s.expect(HtmlLocator.role('button', { name: 'Starting…' })).toBeDisabled()
      const resumed = steward({ phase: 'watching', summary: 'PR doop/app#12 "Fix the login flow": OPEN · resumed' })
      s.resolve(WatchNow, Message.Watched({ status: resumed, now: now + 1_000 }))
      s.expect(Locator.attr('data-pr-steward-phase', 'watching')).toHaveText('Watching')
      s.expect(Locator.attr('data-pr-steward-summary')).toHaveText(resumed.summary)
      s.expect(HtmlLocator.role('button', { name: 'Check now' })).toExist()
    }),
  )

  it.effect('an unwatched pull request shows the watch command for a thread and guesses none', () =>
    Effect.gen(function* () {
      const s = yield* valid()
      s.subscription(Subscription.keyOf('steward', [root, number, 0]), Message.NotWatched({ root, number, slug: config.repo, readAt: now, now }))
      s.expect(Locator.attr('data-pr-steward-section', 'not-watched')).toExist()
      s.expect(Locator.attr('data-pr-steward-watch-command')).toHaveText('notre pr-steward watch doop/app 12 --thread <thread>')
      s.expect(HtmlLocator.role('button', { name: 'Copy command' })).toExist()
      s.expect(HtmlLocator.role('button', { name: 'Watch' })).toBeAbsent()
      s.expect(HtmlLocator.role('button', { name: 'Check now' })).toBeAbsent()
    }),
  )

  it.effect('a failed first read shows the message with Retry, and a later failure keeps the last known status', () =>
    Effect.gen(function* () {
      const first = yield* valid()
      const message =
        'Pull requests need a GitHub token — Turn it on with `notre config set workspace.pullRequests.github.secret secret:GITHUB` (the alias, never the token itself), then retry.'
      first.subscription(Subscription.keyOf('steward', [root, number, 0]), Message.Failed({ message }))
      first.expect(Locator.attr('data-pr-steward-section', 'failed')).toExist()
      first.expect(Locator.attr('data-pr-steward-error')).toHaveText(message)
      first.expect(HtmlLocator.role('button', { name: 'Retry' })).toExist()
      first.expect(Locator.text('Not watched')).toBeAbsent()
      first.click(HtmlLocator.role('button', { name: 'Retry' }))
      first.expect(Locator.attr('data-pr-steward-section', 'loading')).toExist()
      first.expect(Locator.attr('data-pr-steward-error')).toBeAbsent()

      const later = yield* loaded(steward())
      later.subscription(Subscription.keyOf('steward', [root, number, 0]), Message.Failed({ message: 'gh pr view failed — run gh auth login' }))
      later.expect(Locator.attr('data-pr-steward-summary')).toHaveText(steward().summary)
      later.expect(Locator.attr('data-pr-steward-error')).toHaveText('gh pr view failed — run gh auth login')
      later.expect(HtmlLocator.role('button', { name: 'Retry' })).toExist()
    }),
  )
})
