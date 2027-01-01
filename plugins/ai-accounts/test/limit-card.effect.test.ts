// @vitest-environment happy-dom
import { type Command, Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { OperationFailed } from '@notrecode/kernel/errors'
import { IslandEvents } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { pageOperations } from '@notrecode/web-plugin/page-sources'
import { Clock, Effect, Fiber, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { afterEach, beforeEach } from 'vitest'
import { type AccountKind, accountsNext, accountsThread } from '../src/contracts.ts'
import { limitCard as slotItem } from '../src/ui-metadata.ts'
import {
  ContinueWith,
  type ContinueTarget,
  type LimitCardContent,
  limitCardKey,
  limitCardMessageChanged,
  LimitCardMessage,
  LimitCardNoDeps,
  readLimitCard,
  StartLimitCard,
} from '../src/ui/limit-card.ts'

/** A command run by itself, with no page around it. */
// SAFETY: the command type allows reads of the page's framework; this command makes none.
const alone = <A>(answer: Effect.Effect<A, never, Command.FrameworkService>) => answer as Effect.Effect<A>

const hour = 3_600_000
const day = 24 * hour

const pick = (over: Partial<{ account: string; name: string; kind: AccountKind; usedPercent: number | null }> = {}) => ({
  account: 'claude-2',
  name: 'Claude Two',
  kind: 'claude' as const,
  usedPercent: 10,
  resetsAt: null,
  window: null,
  ...over,
})

const spentAccount = (account = 'claude-work', name = 'Claude Work', kind: AccountKind = 'claude') => ({
  account,
  name,
  kind,
  resetsAt: null,
})

interface Hold {
  readonly runId: string
  readonly limit?: boolean
  readonly continuesAt?: number | null
}

const queue = (over: { readonly held?: Hold | null; readonly states?: ReadonlyArray<string> }) => ({
  messages: (over.states ?? ['queued']).map((state, index) => ({ id: `m${index}`, state })),
  paused: false,
  held:
    over.held === undefined || over.held === null
      ? null
      : {
          runId: over.held.runId,
          reason: 'the usage limit is reached',
          limit: over.held.limit ?? true,
          continuesAt: over.held.continuesAt ?? null,
          sendWaitsUntil: null,
        },
})

/** A connection for the card's reads: the setting, the queue, the accounts, the held run and the handoff. */
const cardClient = (options: {
  readonly on?: boolean
  readonly agents?: Record<string, string> | null
  readonly held?: Hold | null
  readonly states?: ReadonlyArray<string>
  readonly next?: ReturnType<typeof pick> | null
  readonly others?: ReadonlyArray<ReturnType<typeof pick>>
  readonly spent?: ReadonlyArray<ReturnType<typeof spentAccount>>
  readonly run?: { readonly id?: string; readonly account?: string } | null
  readonly runs?: ReadonlyArray<{
    readonly runId: string
    readonly state: string
    readonly pendingWait: { readonly key: string; readonly until: number | null } | null
  }>
  readonly runsListFails?: boolean
  readonly routed?: ReadonlyArray<{ readonly kind: AccountKind; readonly account: string; readonly pinned?: boolean }>
  readonly handoff?: (input: Schema.Json) => Effect.Effect<Schema.Json, OperationFailed>
}) => {
  const calls: Array<{ readonly call: string; readonly input: Schema.Json }> = []
  const client = KernelClient.of({
    participant: { id: 'alice', kind: 'human' },
    invoke: operation =>
      Effect.suspend(() => {
        calls.push({ call: operation.id, input: {} })
        const answer =
          operation.id === accountsNext.id
            ? { next: options.next === undefined ? null : options.next, others: options.others ?? [], spent: options.spent ?? [] }
            : operation.id === accountsThread.id
              ? {
                  accounts: (options.routed ?? []).map(entry => ({
                    kind: entry.kind,
                    account: entry.account,
                    pinned: entry.pinned ?? false,
                    setBy: 'person',
                  })),
                }
              : undefined
        if (answer === undefined) return Effect.die(new Error(`unexpected invoke ${operation.id}`))
        return Schema.decodeUnknownEffect(operation.output)(answer).pipe(Effect.orDie)
      }),
    invokeById: (operation, input) =>
      Effect.suspend(() => {
        calls.push({ call: operation, input })
        if (operation === 'config.values')
          return Effect.succeed({ values: { 'ai-accounts.agents': options.agents ?? null, [limitCardKey]: options.on ?? true } })
        if (operation === 'agent.queue.list') return Effect.succeed(queue(options))
        if (operation === 'runs.list') {
          if (options.runsListFails === true)
            return Effect.fail(new OperationFailed({ operationId: 'runs.list', error: 'the runs read failed', hint: 'Try again.' }))
          return Effect.succeed(options.runs ?? [])
        }
        if (operation === 'runs.get') {
          if (options.run === undefined || options.run === null) return Effect.succeed({})
          return Effect.succeed({ agent: { id: options.run.id ?? 'claude-code', account: options.run.account } })
        }
        if (operation === 'threads.handoff') return options.handoff === undefined ? Effect.succeed({ started: true }) : options.handoff(input)
        return Effect.die(new Error(`unexpected invokeById ${operation}`))
      }),
    stream: () => Stream.never,
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

  return { client, calls }
}

/** A read whose settings wait a moment for those of the page's other views. */
const settled = <A, E, R>(read: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const answer = yield* Effect.forkChild(read, { startImmediately: true })
    yield* TestClock.adjust('16 millis')

    return yield* Fiber.join(answer)
  })

const read = (client: KernelClient['Service']) => settled(readLimitCard('t1')).pipe(Effect.provideService(KernelClient, client))

const loaded = (message: LimitCardMessage): LimitCardContent => {
  assert.strictEqual(message._tag, 'Loaded')
  if (message._tag !== 'Loaded') throw new Error('expected a loaded card')
  return message.card
}

const card = (over: Partial<LimitCardContent> = {}): LimitCardContent => ({
  runId: 'run-1',
  title: 'Claude Work has no quota left',
  reset: 'It resets at 15:00.',
  keep: 'Your message is kept. Claude Two has 90% left.',
  waitLabel: 'Wait until 15:00',
  resume: { label: 'Continue with Claude Two', to: { account: 'claude-2' } },
  ...over,
})

const runIdOf = (input: Schema.Json): string | null =>
  typeof input === 'object' && input !== null && !Array.isArray(input) && 'runId' in input && typeof input.runId === 'string' ? input.runId : null

const parkedQuota = (
  over: { readonly runId?: string; readonly until: number; readonly key?: string; readonly state?: string } = { runId: 'run-parked', until: 1 },
) => ({
  runId: over.runId ?? 'run-parked',
  state: over.state ?? 'waiting',
  pendingWait: { key: over.key ?? 'quota-reset:1', until: over.until },
})

const scene = (shown: LimitCardContent | null, threadId = 't1') =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(LimitCardNoDeps, {})
    s.resolve(StartLimitCard, LimitCardMessage.Started({ threadId }))
    s.subscription(Subscription.keyOf('limit-card', [threadId, 0]), shown === null ? LimitCardMessage.Hidden() : LimitCardMessage.Loaded({ card: shown }))

    return s
  })

beforeEach(() => {
  pageOperations.provide(new Set(['threads.handoff']))
})

afterEach(() => {
  pageOperations.provide(null)
})

describe('the usage-limit card', () => {
  it('skips repeated agent outlines while following a queue delivery and extension changes', () => {
    const message = {
      id: 'm1',
      thread: 't1',
      seq: 1,
      parts: [],
      author: { id: 'agent:a', kind: 'agent', installation: null },
      onBehalfOf: null,
      correlationId: 'c1',
      at: 1,
    } as const
    const delta = { _tag: 'Delta', message, cursor: 1 } as const
    assert.isFalse(limitCardMessageChanged({ _tag: 'Snapshot', thread: 't1', messages: [message], cursor: 1 }))
    assert.isFalse(limitCardMessageChanged(delta))
    assert.isTrue(limitCardMessageChanged({ ...delta, message: { ...message, author: { ...message.author, id: 'reader', kind: 'human' } } }))
    assert.isTrue(limitCardMessageChanged({ ...delta, message: { ...message, parts: [{ _tag: 'Extension', kind: 'example', data: null }] } }))
  })

  it('contributes the card on the composer dock, waiting on the person and not folded', () => {
    assert.deepStrictEqual(
      [slotItem._tag, slotItem.slot, slotItem.id, slotItem.asks, 'folds' in slotItem, slotItem.source.module],
      ['SlotItem', 'thread.composer.dock', 'ai-accounts.limit-card', true, false, '@notrecode/ai-accounts/ui/limit-card'],
    )
  })

  it.effect('marks the drawn card for the dock and leaves the mark off while hidden', () =>
    Effect.gen(function* () {
      const hidden = yield* scene(null)
      hidden.expect(Locator.attr('data-limit-card')).toBeAbsent()
      hidden.expect(Locator.attr('hidden')).toExist()
      const shown = yield* scene(card())
      shown.expect(Locator.attr('data-limit-card', 'run-1')).toExist()
    }),
  )

  it.effect('draws nothing while the setting is off, before reading the queue, the newest run or the accounts', () =>
    Effect.gen(function* () {
      const mock = cardClient({ on: false, held: { runId: 'run-1' }, runs: [parkedQuota({ until: 1 })] })
      const message = yield* read(mock.client)
      assert.strictEqual(message._tag, 'Hidden')
      assert.deepStrictEqual(
        mock.calls.map(entry => entry.call),
        ['config.values'],
      )
      const s = yield* scene(null)
      s.expect(Locator.attr('data-limit-card')).toBeAbsent()
      s.expect(Locator.attr('hidden')).toExist()
    }),
  )

  it.effect('draws nothing for a hold that is neither a limit nor a known reset, or with no message waiting', () =>
    Effect.gen(function* () {
      const notLimit = cardClient({ held: { runId: 'run-1', limit: false, continuesAt: null } })
      assert.strictEqual((yield* read(notLimit.client))._tag, 'Hidden')
      const empty = cardClient({ held: { runId: 'run-1', limit: true }, states: [] })
      assert.strictEqual((yield* read(empty.client))._tag, 'Hidden')
      const noHold = cardClient({ held: null })
      assert.strictEqual((yield* read(noHold.client))._tag, 'Hidden')
      assert.notInclude(
        noHold.calls.map(entry => entry.call),
        accountsNext.id,
      )
    }),
  )

  it.effect('a parked quota turn draws the card with Continue even with an empty queue, and the parked run wins over a queue hold', () =>
    Effect.gen(function* () {
      const until = (yield* Clock.currentTimeMillis) + hour
      const empty = cardClient({
        runs: [parkedQuota({ until })],
        held: null,
        states: [],
        spent: [spentAccount('claude-work', 'Claude Work')],
        next: pick({ account: 'claude-2', name: 'Claude Two', kind: 'claude', usedPercent: 10 }),
        run: { id: 'claude-code', account: 'claude-work' },
      })
      const shown = loaded(yield* read(empty.client))
      assert.strictEqual(shown.runId, 'run-parked')
      assert.strictEqual(shown.title, 'Claude Work has no quota left')
      assert.strictEqual(shown.keep, 'Your message is kept. Claude Two has 90% left.')
      assert.match(shown.reset, /^It resets at /u)
      assert.match(shown.waitLabel, /^Wait until /u)
      assert.deepStrictEqual(shown.resume, { label: 'Continue with Claude Two', to: { account: 'claude-2' } })
      assert.isTrue(empty.calls.some(entry => entry.call === 'runs.list'))
      assert.isTrue(empty.calls.some(entry => entry.call === 'runs.get' && runIdOf(entry.input) === 'run-parked'))
      const s = yield* scene(shown)
      s.expect(Locator.attr('data-limit-action', 'continue')).toHaveText('Continue with Claude Two')
      s.expect(Locator.attr('data-limit-action', 'wait')).toExist()

      const both = cardClient({
        runs: [parkedQuota({ runId: 'run-parked-2', until })],
        held: { runId: 'run-1', limit: true, continuesAt: null },
        spent: [spentAccount('claude-work', 'Claude Work')],
        next: pick({ account: 'claude-2', name: 'Claude Two', kind: 'claude' }),
        run: { id: 'claude-code', account: 'claude-work' },
      })
      assert.strictEqual(loaded(yield* read(both.client)).runId, 'run-parked-2')
    }),
  )

  it.effect('a parked run waiting for anything other than a quota reset draws nothing', () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const waits = [
        { runId: 'r1', state: 'waiting', pendingWait: { key: 'agent.retry-now:1', until: now + 60_000 } },
        { runId: 'r2', state: 'waiting', pendingWait: { key: 'sign-in:1', until: now + 60_000 } },
        { runId: 'quota-resume-1-r2', state: 'waiting', pendingWait: { key: 'sign-in:1', until: now + 60_000 } },
        { runId: 'r3', state: 'waitingApproval', pendingWait: null },
        { runId: 'r4', state: 'waiting', pendingWait: null },
        { runId: 'r5', state: 'completed', pendingWait: { key: 'quota-reset:1', until: now + 60_000 } },
      ]
      for (const run of waits) {
        const mock = cardClient({ runs: [run], held: null, states: [] })
        assert.strictEqual((yield* read(mock.client))._tag, 'Hidden')
        assert.notInclude(
          mock.calls.map(entry => entry.call),
          accountsNext.id,
        )
      }
    }),
  )

  it.effect('a parked run keeps its dismissal only for that run, and the run settling hides the card', () =>
    Effect.gen(function* () {
      const until = (yield* Clock.currentTimeMillis) + hour
      const base = {
        held: null,
        states: [],
        spent: [spentAccount('claude-work', 'Claude Work')],
        next: pick({ account: 'claude-2', name: 'Claude Two', kind: 'claude', usedPercent: 10 }),
        run: { id: 'claude-code', account: 'claude-work' },
      }
      const parked = parkedQuota({ runId: 'run-7', until })
      const shown = loaded(yield* read(cardClient({ ...base, runs: [parked] }).client))
      assert.strictEqual(shown.runId, 'run-7')
      const closing = yield* scene(shown)
      closing.click(Locator.attr('data-limit-action', 'wait'))
      closing.expect(Locator.attr('data-limit-card')).toBeAbsent()
      closing.expect(Locator.attr('hidden')).toExist()
      closing.subscription(Subscription.keyOf('limit-card', ['t1', 0]), LimitCardMessage.Loaded({ card: shown }))
      closing.expect(Locator.attr('data-limit-card')).toBeAbsent()
      closing.expect(Locator.attr('hidden')).toExist()
      closing.subscription(Subscription.keyOf('limit-card', ['t1', 0]), LimitCardMessage.Loaded({ card: card({ runId: 'run-8' }) }))
      closing.expect(Locator.attr('data-limit-card', 'run-8')).toExist()

      const settled = cardClient({ ...base, runs: [{ ...parked, state: 'completed', pendingWait: null }] })
      assert.strictEqual((yield* read(settled.client))._tag, 'Hidden')
    }),
  )

  it.effect('a failed runs.list falls back to the queue hold alone', () =>
    Effect.gen(function* () {
      const fallback = cardClient({
        runsListFails: true,
        held: { runId: 'run-1', limit: true, continuesAt: null },
        spent: [spentAccount('claude-work', 'Claude Work')],
        next: pick({ account: 'claude-2', name: 'Claude Two', kind: 'claude' }),
        run: { id: 'claude-code', account: 'claude-work' },
      })
      assert.strictEqual(loaded(yield* read(fallback.client)).runId, 'run-1')
      const nothing = cardClient({ runsListFails: true, held: null, states: [] })
      assert.strictEqual((yield* read(nothing.client))._tag, 'Hidden')
      assert.notInclude(
        nothing.calls.map(entry => entry.call),
        accountsNext.id,
      )
    }),
  )

  it.effect('names the spent account, its reset and the other account with room, and offers Continue with it', () =>
    Effect.gen(function* () {
      const mock = cardClient({
        held: { runId: 'run-1', limit: true, continuesAt: null },
        spent: [spentAccount('claude-work', 'Claude Work', 'claude')],
        next: pick({ account: 'claude-2', name: 'Claude Two', kind: 'claude', usedPercent: 10 }),
        run: { id: 'claude-code', account: 'claude-work' },
        routed: [{ kind: 'claude', account: 'claude-work' }],
      })
      const shown = loaded(yield* read(mock.client))
      assert.strictEqual(shown.title, 'Claude Work has no quota left')
      assert.strictEqual(shown.keep, 'Your message is kept. Claude Two has 90% left.')
      assert.strictEqual(shown.reset, 'Its reset time is unknown.')
      assert.strictEqual(shown.waitLabel, 'Wait')
      assert.deepStrictEqual(shown.resume, { label: 'Continue with Claude Two', to: { account: 'claude-2' } })
    }),
  )

  it.effect('says in 2d 2h when the reset is more than a day away, and reads a null quota as unknown, never 0% or 100%', () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const mock = cardClient({
        held: { runId: 'run-1', limit: true, continuesAt: now + 2 * day + 2 * hour + 30 * 60_000 },
        spent: [spentAccount()],
        next: pick({ account: 'codex-1', name: 'Codex 1', kind: 'codex', usedPercent: null }),
        run: { id: 'claude-code', account: 'claude-work' },
      })
      const shown = loaded(yield* read(mock.client))
      assert.strictEqual(shown.reset, 'It resets in 2d 2h.')
      assert.strictEqual(shown.keep, 'Your message is kept. Codex 1: its quota is unknown.')
      assert.notInclude(shown.keep, '0%')
      assert.notInclude(shown.keep, '100%')
      // Another kind hands off to that kind's agent, read from ai-accounts.agents (not hard-coded).
      assert.deepStrictEqual(shown.resume, { label: 'Continue with Codex 1', to: { agent: 'codex', account: 'codex-1' } })
      const renamed = yield* read(
        cardClient({
          held: { runId: 'run-1', limit: true, continuesAt: null },
          spent: [spentAccount()],
          next: pick({ account: 'codex-1', name: 'Codex 1', kind: 'codex' }),
          run: { id: 'claude-code', account: 'claude-work' },
          agents: { 'my-codex': 'codex' },
        }).client,
      )
      assert.deepStrictEqual(loaded(renamed).resume?.to, { agent: 'my-codex', account: 'codex-1' })
    }),
  )

  it.effect('says This account has no quota left when the held run does not name a known spent account, never a guess', () =>
    Effect.gen(function* () {
      const unnamed = loaded(
        yield* read(
          cardClient({
            held: { runId: 'run-1', limit: true, continuesAt: null },
            spent: [spentAccount('claude-work', 'Claude Work'), spentAccount('claude-other', 'Claude Other')],
            run: null,
            routed: [
              { kind: 'claude', account: 'claude-work' },
              { kind: 'claude', account: 'claude-other' },
            ],
          }).client,
        ),
      )
      assert.strictEqual(unnamed.title, 'This account has no quota left')
      const routed = loaded(
        yield* read(
          cardClient({
            held: { runId: 'run-1', limit: true, continuesAt: null },
            spent: [spentAccount('claude-work', 'Claude Work')],
            run: null,
            routed: [{ kind: 'claude', account: 'claude-work' }],
          }).client,
        ),
      )
      assert.strictEqual(routed.title, 'Claude Work has no quota left')
    }),
  )

  it.effect('with no other account with room, offers only Wait and Pick a model; Wait closes that hold only', () =>
    Effect.gen(function* () {
      const mock = cardClient({
        held: { runId: 'run-1', limit: true, continuesAt: null },
        spent: [spentAccount()],
        next: null,
        others: [],
        run: { id: 'claude-code', account: 'claude-work' },
      })
      const shown = loaded(yield* read(mock.client))
      assert.isNull(shown.resume)
      assert.strictEqual(shown.keep, 'Your message is kept.')
      const s = yield* scene(shown)
      s.expect(Locator.attr('data-limit-action', 'continue')).toBeAbsent()
      s.expect(Locator.attr('data-limit-action', 'wait')).toExist()
      s.expect(Locator.attr('data-limit-action', 'pick')).toExist()
      s.click(Locator.attr('data-limit-action', 'pick')).emitted(IslandEvents.RunCommand({ command: 'picker.open', input: {} }))

      const closing = yield* scene(shown)
      closing.click(Locator.attr('data-limit-action', 'wait'))
      closing.expect(Locator.attr('data-limit-card')).toBeAbsent()
      closing.expect(Locator.attr('hidden')).toExist()
      closing.subscription(Subscription.keyOf('limit-card', ['t1', 0]), LimitCardMessage.Loaded({ card: shown }))
      closing.expect(Locator.attr('data-limit-card')).toBeAbsent()
      closing.expect(Locator.attr('hidden')).toExist()
      closing.subscription(Subscription.keyOf('limit-card', ['t1', 0]), LimitCardMessage.Loaded({ card: card({ runId: 'run-2' }) }))
      closing.expect(Locator.attr('data-limit-card', 'run-2')).toExist()
    }),
  )

  it.effect('shows Wait and Pick a model, without Continue, when the handoff plugin is not served', () =>
    Effect.gen(function* () {
      pageOperations.provide(new Set([]))
      const mock = cardClient({
        held: { runId: 'run-1', limit: true, continuesAt: null },
        spent: [spentAccount()],
        next: pick({ account: 'claude-2', name: 'Claude Two', kind: 'claude' }),
        run: { id: 'claude-code', account: 'claude-work' },
      })
      const shown = loaded(yield* read(mock.client))
      assert.isNull(shown.resume)
      assert.strictEqual(shown.keep, 'Your message is kept. Claude Two has 90% left.')
      const s = yield* scene(shown)
      s.expect(Locator.attr('data-limit-action', 'continue')).toBeAbsent()
      s.expect(Locator.attr('data-limit-action', 'wait')).toExist()
      s.expect(Locator.attr('data-limit-action', 'pick')).toExist()
    }),
  )

  it.effect('draws the title, two lines of words and both full-width buttons, with Continue asking for the handoff', () =>
    Effect.gen(function* () {
      const s = yield* scene(card())
      s.expect(Locator.attr('data-limit-title', '')).toHaveText('Claude Work has no quota left')
      s.expect(Locator.attr('data-limit-reset', '')).toHaveText('It resets at 15:00.')
      s.expect(Locator.attr('data-limit-keep', '')).toHaveText('Your message is kept. Claude Two has 90% left.')
      s.click(Locator.attr('data-limit-action', 'continue')).expectHas(ContinueWith.make({ threadId: 't1', to: { account: 'claude-2' } }))
      s.resolve(ContinueWith, LimitCardMessage.Continued())
    }),
  )

  it.effect('asks for exactly one threads.handoff with the account, in continue mode, and decodes its answer', () =>
    Effect.gen(function* () {
      const mock = cardClient({ handoff: () => Effect.succeed({ started: true }) })
      const run = yield* ContinueWith.pipe(Effect.provide(ContinueWith.layer), Effect.provideService(KernelClient, mock.client))
      const message = yield* alone(run({ threadId: 't1', to: { account: 'claude-2' } }))
      assert.strictEqual(message._tag, 'Continued')
      assert.deepStrictEqual(mock.calls, [{ call: 'threads.handoff', input: { threadId: 't1', to: { account: 'claude-2' }, mode: 'continue' } }])
    }),
  )

  it.effect('disables both buttons while Continue runs, shows a failure with its reason, and brings both back', () =>
    Effect.gen(function* () {
      const s = yield* scene(card())
      s.click(Locator.attr('data-limit-action', 'continue'))
      s.expect(Locator.attr('data-limit-action', 'continue')).toBeDisabled()
      s.expect(Locator.attr('data-limit-action', 'wait')).toBeDisabled()
      s.resolve(
        ContinueWith,
        LimitCardMessage.ContinueFailed({ message: 'Could not continue on the other account: the account was refused — Pick another account' }),
      )
      s.expect(Locator.attr('data-limit-error', '')).toHaveText(/the account was refused/u)
      s.expect(Locator.attr('data-limit-action', 'continue')).toBeDisabled(false)
      s.expect(Locator.attr('data-limit-action', 'wait')).toBeDisabled(false)
    }),
  )

  it.effect('hides on success and reads again for the handoff, and emits the picker for Pick a model', () =>
    Effect.gen(function* () {
      const s = yield* scene(card())
      s.click(Locator.attr('data-limit-action', 'continue'))
      s.resolve(ContinueWith, LimitCardMessage.Continued())
      s.expect(Locator.attr('data-limit-card')).toBeAbsent()
      s.expect(Locator.attr('hidden')).toExist()
      assert.deepStrictEqual([...s.subscriptions], [Subscription.keyOf('limit-card', ['t1', 1])])

      const picking = yield* scene(card({ resume: null, waitLabel: 'Wait' }))
      picking.click(Locator.attr('data-limit-action', 'pick')).emitted(IslandEvents.RunCommand({ command: 'picker.open', input: {} }))
    }),
  )

  it.effect('Continue with another kind carries that kind’s agent and the account', () =>
    Effect.gen(function* () {
      const mock = cardClient({ handoff: () => Effect.succeed({ started: true }) })
      const to: ContinueTarget = { agent: 'codex', account: 'codex-1' }
      const run = yield* ContinueWith.pipe(Effect.provide(ContinueWith.layer), Effect.provideService(KernelClient, mock.client))
      const message = yield* alone(run({ threadId: 't1', to }))
      assert.strictEqual(message._tag, 'Continued')
      assert.deepStrictEqual(mock.calls[0]?.input, { threadId: 't1', to: { agent: 'codex', account: 'codex-1' }, mode: 'continue' })
    }),
  )
})
