// @vitest-environment happy-dom
import { type Command, Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { OperationDef, UnaryKind } from '@notrecode/kernel/operation'
import { IslandEvents } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Queue, Ref, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { type AccountView, type NextPick } from '../src/contracts.ts'
import { AiAccountsOptions } from '../src/options.ts'
import { quotaPanel, quotaRing } from '../src/ui-metadata.ts'
import { liveQuotaRing, QuotaRing, quotaRingKey, readQuotaRing, RingMessage } from '../src/ui/quota-ring.ts'
import { QuotaViewNoDeps, QuotaViewMessage, Reload } from '../src/ui/quota-view.ts'

/** A command run by itself, with no page around it. */
// SAFETY: the command type allows reads of the page's framework; this command makes none.
const alone = <A>(answer: Effect.Effect<A, never, Command.FrameworkService>) => answer as Effect.Effect<A>

const hour = 3_600_000
/** A second, in steps: a change passes a few fibers before its wait starts, and one jump of the clock would end before that. */
const pass = Effect.repeat(TestClock.adjust('50 millis'), { times: 20 })
const now = 1_765_000_000_000

const pick = (over: Partial<NextPick> = {}): NextPick => ({
  account: 'claude-work',
  name: 'Claude Work',
  kind: 'claude',
  usedPercent: 64,
  resetsAt: now + 2 * hour,
  window: 'Session',
  ...over,
})

const view = (id: string, over: Partial<AccountView['account']> = {}, quota: AccountView['quota'] = null): AccountView => ({
  account: {
    id,
    kind: 'claude',
    displayName: id === 'claude-work' ? 'Claude Work' : 'Codex 1',
    host: 'local',
    profileDir: `/profiles/${id}`,
    secret: null,
    provider: null,
    enabled: true,
    priority: 0,
    labels: [],
    allowExtraUsage: false,
    createdAt: now - 1_000,
    ...over,
  },
  auth: { account: id, state: 'authenticated', method: 'chatgpt', detail: '', checkedAt: now - 60_000 },
  quota,
  readDueAt: null,
})

const claude = view(
  'claude-work',
  {},
  {
    account: 'claude-work',
    state: 'known',
    windows: [{ id: 'five_hour', label: 'Session', kind: 'session', usedPercent: 64, resetsAt: now + 2 * hour, windowMinutes: 300 }],
    extraUsage: null,
    exhausted: false,
    exhaustedUntil: null,
    remainingPercent: 36,
    reason: null,
    checkedAt: now - 60_000,
  },
)

const codex = view('codex-1', { kind: 'codex', displayName: 'Codex 1' }, null)

const answer = (
  over: Partial<{
    next: NextPick | null
    others: NextPick[]
    spent: { account: string; name: string; kind: 'claude' | 'codex'; resetsAt: number | null }[]
  }> = {},
) => ({
  next: pick(),
  others: [],
  spent: [],
  ...over,
})

/** The operation refuses with its own declared error, as the page receives it. */
const refuse = <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, error: unknown): Effect.Effect<never, E> =>
  operation.error === undefined
    ? Effect.die(`${operation.id} declares no error`)
    : Schema.decodeUnknownEffect(operation.error)(error).pipe(Effect.orDie, Effect.flatMap(Effect.fail))

const lockedStore = { _tag: 'AccountStoreFailure', message: 'the store is locked', hint: 'try again' }

/** A connection whose only work is the ring's own read: config.values answers the setting, accounts.next the account. */
const ringClient = (options: { readonly on: boolean; readonly next: NextPick | null; readonly fails?: boolean }) => {
  const asked: Array<string> = []
  const client = KernelClient.of({
    participant: { id: 'alice', kind: 'human' },
    invoke: operation =>
      Effect.suspend(() => {
        asked.push(operation.id)
        return options.fails === true
          ? refuse(operation, lockedStore)
          : Schema.decodeUnknownEffect(operation.output)(answer({ next: options.next })).pipe(Effect.orDie)
      }),
    invokeById: operation =>
      Effect.suspend(() => {
        asked.push(operation)
        return Effect.succeed({ values: { [quotaRingKey]: options.on } })
      }),
    stream: () => Stream.never,
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

  return { client, asked }
}

const panel = (loaded: { readonly answer: ReturnType<typeof answer>; readonly accounts: ReadonlyArray<AccountView>; readonly now?: number }) =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(QuotaViewNoDeps, {})

    return scene.subscription(
      Subscription.keyOf('quota', [0]),
      QuotaViewMessage.Loaded({ answer: loaded.answer, accounts: loaded.accounts, now: loaded.now ?? now }),
    )
  })

describe('the quota ring', () => {
  it('contributes the ring on the thread list toolbar and the quota panel kind', () => {
    assert.deepStrictEqual(
      [quotaRing._tag, quotaRing.slot, quotaRing.id, quotaRing.source.module],
      ['SlotItem', 'threads.list-toolbar', 'ai-accounts.quota-ring', '@notrecode/ai-accounts/ui/quota-ring'],
    )
    assert.deepStrictEqual(
      [quotaPanel._tag, quotaPanel.id, 'params' in quotaPanel, quotaPanel.header, quotaPanel.multiple, quotaPanel.source.module],
      ['PanelKind', 'ai-accounts-quota', false, 'own', true, '@notrecode/ai-accounts/ui/quota-view'],
    )
  })

  it('declares quotaRing and limitCard, both off by default', () => {
    assert.isTrue(Schema.is(AiAccountsOptions)({ quotaRing: false, limitCard: false }))
    assert.isTrue(Schema.is(AiAccountsOptions)({ quotaRing: true, limitCard: true }))
    assert.isFalse(Schema.is(AiAccountsOptions)({ quotaRing: 'yes' }))
  })

  // The ring is a small status in the toolbar: off is nothing at all, not an empty frame.
  it.effect('draws nothing while the setting is off', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(QuotaRing, {})
      s.subscription('quota', RingMessage.Hidden())
      s.expect(Locator.attr('data-quota-ring')).toBeAbsent()
    }),
  )

  it.effect('reads the setting first and only then accounts.next, and stays hidden when off', () =>
    Effect.gen(function* () {
      const off = ringClient({ on: false, next: pick() })
      const hidden = yield* readQuotaRing.pipe(Effect.provideService(KernelClient, off.client))
      assert.strictEqual(hidden._tag, 'Hidden')
      assert.deepStrictEqual(off.asked, ['config.values'])

      const on = ringClient({ on: true, next: pick() })
      const loaded = yield* readQuotaRing.pipe(Effect.provideService(KernelClient, on.client))
      assert.strictEqual(loaded._tag, 'Loaded')
      assert.strictEqual(loaded._tag === 'Loaded' ? loaded.next?.account : null, 'claude-work')
      assert.deepStrictEqual(on.asked, ['config.values', 'accounts.next'])

      const broken = ringClient({ on: true, next: pick(), fails: true })
      const hiddenWhenBroken = yield* readQuotaRing.pipe(Effect.provideService(KernelClient, broken.client))
      assert.strictEqual(hiddenWhenBroken._tag, 'Hidden', 'a failed read draws nothing')
    }),
  )

  it.effect('reads again when an account changes or the setting turns off, and not for a working change', () =>
    Effect.gen(function* () {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      const accountEvents = yield* Queue.unbounded<Schema.Json>()
      const configEvents = yield* Queue.unbounded<Schema.Json>()
      const asked: Array<string> = []
      let on = true
      const client = KernelClient.of({
        participant: { id: 'alice', kind: 'human' },
        invoke: operation =>
          Effect.suspend(() => {
            asked.push(operation.id)
            return Schema.decodeUnknownEffect(operation.output)(answer({ next: pick() })).pipe(Effect.orDie)
          }),
        invokeById: operation =>
          Effect.suspend(() => {
            asked.push(operation)
            return Effect.succeed({ values: { [quotaRingKey]: on } })
          }),
        stream: operation =>
          operation.id === 'accounts.watch'
            ? Stream.fromQueue(accountEvents).pipe(Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event).pipe(Effect.orDie)))
            : operation.id === 'config.changes'
              ? Stream.fromQueue(configEvents).pipe(Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event).pipe(Effect.orDie)))
              : Stream.never,
        generations: Stream.empty,
        status: Stream.empty,
        nextAttempt: Stream.empty,
        retryNow: Effect.void,
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      })
      const seen = yield* Ref.make<Array<RingMessage>>([])
      yield* liveQuotaRing.pipe(
        Stream.runForEach(message => Ref.update(seen, list => [...list, message])),
        Effect.provideService(KernelClient, client),
        Effect.forkChild,
      )
      yield* pass
      assert.deepStrictEqual(
        (yield* Ref.get(seen)).map(message => message._tag),
        ['Loaded'],
      )
      yield* Queue.offer(accountEvents, { account: 'claude-work', change: 'state' })
      yield* pass
      assert.isAtLeast((yield* Ref.get(seen)).length, 2, 'a quota change reads the ring again')
      const before = asked.length
      yield* Queue.offer(accountEvents, { account: 'claude-work', change: 'working' })
      yield* pass
      assert.strictEqual(asked.length, before, 'a working change is not a quota change')
      on = false
      yield* Queue.offer(configEvents, { key: 'ai-accounts.quotaRing', scope: 'installation', value: false })
      yield* pass
      assert.strictEqual((yield* Ref.get(seen)).at(-1)?._tag, 'Hidden', 'turning the setting off hides the ring')
    }),
  )

  it.effect('draws the next account’s percent, names it in words, and opens the quota panel on a press', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(QuotaRing, {})
      s.subscription('quota', RingMessage.Loaded({ next: pick(), spent: [] }))
      const button = Locator.attr('data-quota-ring', 'claude-work')
      s.expect(button).toExist()
      s.expect(button).toHaveAttribute('aria-label', 'Quota: Claude Work, 64 percent used')
      s.expect(button).toHaveAttribute('data-quota-usage', '64')
      s.click(button).emitted(IslandEvents.OpenPanel({ kind: 'ai-accounts-quota', params: {} }))
    }),
  )

  // Golden rule 19: unread is unknown, never 0% used.
  it.effect('draws a ? when the quota was never read', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(QuotaRing, {})
      const next = pick({ usedPercent: null, resetsAt: null, window: null })
      s.subscription('quota', RingMessage.Loaded({ next, spent: [] }))
      const button = Locator.attr('data-quota-ring', 'claude-work')
      s.expect(Locator.inside(button, Locator.text('?'))).toExist()
      s.expect(button).toHaveAttribute('aria-label', 'Quota: Claude Work, usage unknown')
      s.expect(button).toHaveAttribute('data-quota-usage', 'unknown')
    }),
  )

  it.effect('names No account and its next step when no account is usable', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(QuotaRing, {})
      s.subscription('quota', RingMessage.Loaded({ next: null, spent: [] }))
      const button = Locator.attr('data-quota-ring', 'none')
      const words = 'No account available. Open Quota to add or sign in to an account.'
      s.expect(button).toHaveText('?')
      s.expect(button).toHaveAttribute('aria-label', words)
      s.expect(button).toHaveAttribute('data-tip', words)
    }),
  )

  it.effect('says no quota is left, not that no account exists, when every account is spent', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(QuotaRing, {})
      s.subscription('quota', RingMessage.Loaded({ next: null, spent: [{ account: 'claude-work', name: 'Claude Work', kind: 'claude', resetsAt: null }] }))
      const button = Locator.attr('data-quota-ring', 'none')
      s.expect(button).toHaveText('?')
      s.expect(button).toHaveAttribute('data-tip', 'No account has quota left. Open Quota to see when each one resets.')
    }),
  )
})

describe('the quota panel', () => {
  // The words, the ring and the bar count the same thing: 64% used is a bar filled to 64%.
  it.effect('fills each bar with what its words say is used', () =>
    Effect.gen(function* () {
      const s = yield* panel({ answer: answer(), accounts: [claude] })
      const window = Locator.attr('data-account-window', 'five_hour')
      s.expect(window).toHaveText(/64% used/)
      s.expect(Locator.inside(window, Locator.attr('data-tone', 'ok'))).toHaveAttribute('style', /width: ?64%/)
    }),
  )

  it.effect('names the account that is back first when every account is spent', () =>
    Effect.gen(function* () {
      const spent = [
        { account: 'codex-1', name: 'Codex 1', kind: 'codex' as const, resetsAt: now + 72 * hour },
        { account: 'claude-work', name: 'Claude Work', kind: 'claude' as const, resetsAt: now + 50 * hour },
      ]
      const s = yield* panel({ answer: answer({ next: null, spent }), accounts: [claude, codex] })
      s.expect(Locator.text('No account has quota left')).toExist()
      s.expect(Locator.text('Claude Work is back first. It resets in 2d 2h.')).toExist()
    }),
  )

  it.effect('asks the CLIs again on Refresh', () =>
    Effect.gen(function* () {
      const asked: Array<string> = []
      const base = ringClient({ on: true, next: pick() }).client
      const client = KernelClient.of({
        ...base,
        invoke: operation =>
          Effect.suspend(() => {
            asked.push(operation.id)
            return Schema.decodeUnknownEffect(operation.output)([]).pipe(Effect.orDie)
          }),
      })
      const run = yield* Reload.pipe(Effect.provide(Reload.layer), Effect.provideService(KernelClient, client))
      const message = yield* alone(run({}))
      assert.deepStrictEqual([message._tag, asked], ['Refreshed', ['accounts.refresh']])
    }),
  )

  it.effect('heads with Next turn uses <name>, the ring, and when it resets, and draws the account cards', () =>
    Effect.gen(function* () {
      const s = yield* panel({ answer: answer(), accounts: [claude, codex] })
      s.expect(Locator.attr('data-ai-accounts-quota', '')).toExist()
      s.expect(Locator.attr('data-quota-next', 'claude-work')).toHaveText('Next turn uses Claude Work')
      s.expect(Locator.attr('data-quota-summary', '')).toHaveText(/64% of this session is used\./)
      s.expect(Locator.attr('data-quota-summary', '')).toHaveText(/It resets at \d{1,2}:\d\d(?:[\s\u202F]?[AP]M)?\./)
      s.expect(Locator.attr('data-account-card', 'claude-work')).toExist()
      s.expect(Locator.attr('data-account-card', 'codex-1')).toExist()
      s.expect(Locator.inside(Locator.attr('data-account-card', 'claude-work'), Locator.attr('data-account-window', 'five_hour'))).toExist()
      s.expect(Locator.attr('data-account-card', 'claude-work')).toHaveText(/Resets in 2h 0m/)
    }),
  )

  it.effect('has its own words and next step when no account is usable', () =>
    Effect.gen(function* () {
      const s = yield* panel({ answer: answer({ next: null, spent: [] }), accounts: [claude, codex] })
      s.expect(Locator.inside(Locator.attr('data-quota-empty', ''), Locator.text('No account available'))).toExist()
      s.expect(Locator.text('Add or sign in to an account in AI accounts.')).toExist()
      s.click(Locator.attr('data-quota-open-accounts', '')).emitted(IslandEvents.OpenPanel({ kind: 'ai-accounts', params: {} }))
    }),
  )

  it.effect('reads again for a refresh command, never on a timer', () =>
    Effect.gen(function* () {
      const s = yield* panel({ answer: answer(), accounts: [claude] })
      s.click(Locator.attr('data-quota-refresh', '')).expectHas(Reload.make())
      s.resolve(Reload, QuotaViewMessage.Refreshed())
        .subscription(Subscription.keyOf('quota', [1]), QuotaViewMessage.Loaded({ answer: answer(), accounts: [claude], now: now + 1_000 }))
        .expect(Locator.attr('data-account-card', 'claude-work'))
        .toExist()
    }),
  )

  // Writing plugins rule 7: two panel instances keep their own state.
  it.effect('keeps two instances independent', () =>
    Effect.gen(function* () {
      const first = yield* panel({ answer: answer({ next: pick() }), accounts: [claude] })
      const second = yield* panel({
        answer: answer({ next: pick({ account: 'codex-1', name: 'Codex 1', kind: 'codex', usedPercent: 12 }) }),
        accounts: [codex],
      })
      first.expect(Locator.attr('data-quota-next', 'claude-work')).toHaveText('Next turn uses Claude Work')
      second.expect(Locator.attr('data-quota-next', 'codex-1')).toHaveText('Next turn uses Codex 1')
      first
        .click(Locator.attr('data-quota-refresh', ''))
        .expectHas(Reload.make())
        .resolve(Reload, QuotaViewMessage.Refreshed())
        .subscription(Subscription.keyOf('quota', [1]), QuotaViewMessage.Loaded({ answer: answer({ next: pick() }), accounts: [claude], now: now + 1_000 }))
      second.expect(Locator.attr('data-account-card', 'codex-1')).toExist()
      second.expect(Locator.attr('data-account-card', 'claude-work')).toBeAbsent()
    }),
  )

  it.effect('opens an account’s AI accounts panel from its card', () =>
    Effect.gen(function* () {
      const s = yield* panel({ answer: answer(), accounts: [claude] })
      s.click(Locator.attr('data-account-select', 'claude-work')).emitted(IslandEvents.OpenPanel({ kind: 'ai-accounts', params: { account: 'claude-work' } }))
    }),
  )
})
