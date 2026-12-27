import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import { exposureOf } from '@notrecode/runtime-contracts/exposure-groups'
import { CallerGrant } from '@notrecode/kernel/invocation'
import { Effect, Tracer } from 'effect'
import { TestClock } from 'effect/testing'
import { accountsAdd, accountsMarkRefused, accountsNext, accountsObserveRateLimits, accountsSelect, accountsUseForThread } from '../src/contracts.ts'
import { aiAccountsPlugin } from '../src/plugin.ts'
import { accountsKernel, recordingTracer, withStore } from './harness.ts'

const minute = 60_000

describe('accounts.next', () => {
  it.effect('offers an account whose provider has a list of allowed models, and its turn runs a model of that list only', () =>
    Effect.gen(function* () {
      const only = ['claude-opus-5-6', 'claude-haiku-5-5']
      const { kernel, database } = yield* accountsKernel({ accounts: { cli: { claude: { only } }, probeOnSelect: false } })
      yield* kernel.invoke(accountsAdd, { id: 'listed', kind: 'claude', displayName: 'Listed' })
      const read = () => withStore(database, store => store.list({}))
      const before = yield* read()
      const answer = yield* kernel.invoke(accountsNext, { thread: 't' })
      assert.strictEqual(answer.next?.account, 'listed')
      assert.deepStrictEqual(yield* read(), before, 'the offer changes no account, its extra usage included')

      // What the limit card's button does: the thread is pinned to the account, and its next turn names no model.
      yield* kernel.invoke(accountsUseForThread, { thread: 't', account: 'listed' })
      const turn = { agent: 'claude-code', threadId: 't', exclude: [] }
      for (const path of [{}, { strictQuota: true }, { strictQuota: true, requiredAccount: 'listed' }]) {
        const lease = yield* kernel.invoke(agentExternalAccount, { ...turn, ...path })
        assert.strictEqual(lease.account, 'listed')
        assert.include(only, lease.model)
        // A thread still set to a model outside the list is refused before any CLI starts, never run on it.
        const refused = yield* Effect.flip(kernel.invoke(agentExternalAccount, { ...turn, ...path, model: 'claude-sonnet-5-6' }))
        assert.strictEqual(refused._tag, 'ExternalAccountUnavailable')
        assert.include(refused.message, 'claude-sonnet-5-6 is not one of the models')
      }
      assert.deepStrictEqual(
        (yield* read()).map(stored => stored.account),
        before.map(stored => stored.account),
        'the turn changes no account, its extra usage included',
      )
    }),
  )

  it.effect('names the pinned account and leaves the last-used and sticky values unchanged', () =>
    Effect.gen(function* () {
      const { kernel, database } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'high', kind: 'claude', displayName: 'High Claude', priority: 0 })
      yield* kernel.invoke(accountsAdd, { id: 'low', kind: 'claude', displayName: 'Low Claude', priority: 1 })
      // A selection first records a last-used time (at 0) to compare against.
      yield* kernel.invoke(accountsSelect, { kind: 'claude' })
      yield* kernel.invoke(accountsUseForThread, { thread: 't', account: 'low' })
      // Later, so any touch a preview wrote would move the time.
      yield* TestClock.adjust(5 * minute)
      const snapshot = () =>
        withStore(database, store =>
          Effect.all(
            {
              states: store.states(['high', 'low']),
              pinned: store.pinnedFor('t', 'claude'),
              stickyT: store.sticky('t', 'claude'),
              stickyFresh: store.sticky('fresh', 'claude'),
            },
            { concurrency: 4 },
          ),
        )
      const before = yield* snapshot()
      assert.strictEqual(before.states.get('high')?.lastUsedAt, 0)
      const pinned = yield* kernel.invoke(accountsNext, { kind: 'claude', thread: 't' })
      assert.strictEqual(pinned.next?.account, 'low', "the person's pinned account leads")
      assert.deepStrictEqual(
        pinned.others.map(pick => pick.account),
        ['high'],
      )
      const ranked = yield* kernel.invoke(accountsNext, { kind: 'claude', thread: 'fresh' })
      assert.strictEqual(ranked.next?.account, 'high', 'otherwise the strategy ranks')
      const after = yield* snapshot()
      assert.deepStrictEqual(after, before, 'a preview touches and sticks nothing')
    }),
  )

  it.effect('puts a spent account in spent with when it resets', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'spent-one', kind: 'claude', displayName: 'Spent Claude', priority: 0 })
      yield* kernel.invoke(accountsAdd, { id: 'fresh', kind: 'claude', displayName: 'Fresh Claude', priority: 1 })
      const until = 30 * minute
      yield* kernel.invoke(accountsMarkRefused, { account: 'spent-one', refusal: 'quota', message: 'usage limit reached', until })
      const answer = yield* kernel.invoke(accountsNext, { kind: 'claude' })
      assert.strictEqual(answer.next?.account, 'fresh')
      assert.deepStrictEqual(answer.spent, [{ account: 'spent-one', name: 'Spent Claude', kind: 'claude', resetsAt: until }])
    }),
  )

  it.effect('an account with no reading gives usedPercent null, never 0', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'unread', kind: 'claude', displayName: 'Unread Claude' })
      const answer = yield* kernel.invoke(accountsNext, { kind: 'claude' })
      assert.deepStrictEqual(answer.next, {
        account: 'unread',
        name: 'Unread Claude',
        kind: 'claude',
        usedPercent: null,
        resetsAt: null,
        window: null,
      })
      assert.deepStrictEqual(answer.others, [])
      assert.deepStrictEqual(answer.spent, [])
    }),
  )

  it.effect('reports the binding window of a recorded reading, across kinds when none is named', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-a', kind: 'claude', displayName: 'Claude Work' })
      const reset = 30 * minute
      yield* kernel.invoke(accountsObserveRateLimits, {
        account: 'cc-a',
        windows: [
          { id: 'five_hour', usedPercent: 64, resetsAt: reset, status: 'allowed' },
          { id: 'seven_day', usedPercent: 12, resetsAt: 7 * 24 * 60 * minute, status: 'allowed' },
        ],
      })
      const answer = yield* kernel.invoke(accountsNext, {})
      assert.deepStrictEqual(answer.next, {
        account: 'cc-a',
        name: 'Claude Work',
        kind: 'claude',
        usedPercent: 64,
        resetsAt: reset,
        window: 'Session',
      })
    }),
  )

  it.effect('starts no CLI reading a preview, even with no reading yet recorded', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-a', kind: 'claude' })
      const answer = yield* kernel.invoke(accountsNext, { kind: 'claude' }).pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert.strictEqual(answer.next?.account, 'cc-a')
      assert.deepStrictEqual(
        spans.filter(span => span.name === 'accounts refresh account' || span.name === 'account cli run').map(span => span.name),
        [],
      )
    }),
  )

  it('serves the preview to a UI client only', () => {
    const operations = aiAccountsPlugin().operations ?? []
    const expand = (expose: ReadonlyArray<string>) => exposureOf({ expose, operations })
    assert.include(expand(['@ui']), 'accounts.next')
    for (const expose of [['@default'], ['@guest'], ['@tools'], ['@admin']]) assert.notInclude(expand(expose), 'accounts.next')
  })

  it.effect('refuses a guest whose grant does not name accounts.next', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-a', kind: 'claude' })
      const guest = yield* Effect.flip(kernel.invoke(accountsNext, {}).pipe(Effect.provideService(CallerGrant, new Set(['accounts.status']))))
      assert.strictEqual(guest._tag, 'OperationDenied')
      assert.match(guest._tag === 'OperationDenied' ? guest.reason : '', /accounts\.next/)
      const granted = yield* kernel.invoke(accountsNext, {}).pipe(Effect.provideService(CallerGrant, new Set(['accounts.next'])))
      assert.strictEqual(granted.next?.account, 'cc-a')
    }),
  )
})
