import { assert, describe, it } from '@effect/vitest'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import type { AccountChoice } from '@notrecode/runtime-contracts/account-choice'
import { configResolve } from '@notrecode/runtime-contracts/config-resolve'
import { Effect, Schema } from 'effect'
import { accountsAdd, accountsMarkRefused, accountsSelect, accountsThread, accountsUseForThread } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

const agentsGet = defineOperation({
  id: 'agents.get',
  kind: 'query',
  description: 'One agent.',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Json,
})

/** Three Claude accounts and a Codex one, on a thread `t` whose agent, Planner, runs on Claude Code as `account`. */
const threadOfAgent = (account: AccountChoice | null, route: Schema.Json = null) =>
  Effect.gen(function* () {
    const { kernel } = yield* accountsKernel({
      plugins: [
        definePlugin({
          id: 'thread-agent-fixture',
          version: '1.0.0',
          operations: [configResolve, agentsGet],
          setup: Effect.succeed([
            contribute(configResolve).impl({
              name: 'thread-agent',
              run: ({ key, threadId }) =>
                Effect.succeed({
                  key,
                  value: threadId === 't' ? (key === 'agent-loop.agent' ? 'planner' : key === 'agent-loop.modelRoute' ? route : null) : null,
                  source: threadId === 't' ? ('thread' as const) : ('default' as const),
                  apply: 'live' as const,
                  threadScoped: true,
                }),
            }),
            contribute(agentsGet).impl({
              name: 'planner',
              run: ({ id }) => Effect.succeed({ id, name: 'Planner', harness: 'claude-code', model: null, account }),
            }),
          ]),
        }),
      ],
    })
    yield* kernel.invoke(accountsAdd, { id: 'cc-one', kind: 'claude', priority: 0 })
    yield* kernel.invoke(accountsAdd, { id: 'cc-two', kind: 'claude', priority: 1 })
    yield* kernel.invoke(accountsAdd, { id: 'cc-other', kind: 'claude', priority: 2 })
    yield* kernel.invoke(accountsAdd, { id: 'cx', kind: 'codex' })

    return {
      choose: (chosen: string, thread = 't') => kernel.invoke(accountsUseForThread, { thread, account: chosen }),
      release: (chosen: string) => kernel.invoke(accountsUseForThread, { thread: 't', account: chosen, release: true }),
      stored: kernel.invoke(accountsThread, { thread: 't' }).pipe(Effect.map(found => found.accounts)),
    }
  })

describe('accounts.useForThread', () => {
  it.effect("leads the thread's routing under any strategy, holds while it is spent, and lets go on release", () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'high', kind: 'claude', priority: 0 })
      yield* kernel.invoke(accountsAdd, { id: 'low', kind: 'claude', priority: 2 })
      const select = (thread: string) => kernel.invoke(accountsSelect, { kind: 'claude', thread }).pipe(Effect.map(found => found.account.id))
      assert.strictEqual(yield* select('t'), 'high', 'priority routes to the first account')

      assert.deepStrictEqual(yield* kernel.invoke(accountsUseForThread, { thread: 't', account: 'low' }), {
        thread: 't',
        kind: 'claude',
        account: 'low',
        pinned: true,
      })
      assert.strictEqual(yield* select('t'), 'low', "the person's choice leads under priority")
      assert.strictEqual(yield* select('other'), 'high', 'only for that thread')
      assert.deepStrictEqual((yield* kernel.invoke(accountsThread, { thread: 't' })).accounts, [
        { kind: 'claude', account: 'low', pinned: true, setBy: 'person' },
      ])

      // Spent: another account stands in, and the choice is still there for when it resets.
      yield* kernel.invoke(accountsMarkRefused, { account: 'low', refusal: 'quota', message: 'usage limit reached' })
      assert.strictEqual(yield* select('t'), 'high')
      assert.deepStrictEqual((yield* kernel.invoke(accountsThread, { thread: 't' })).accounts, [
        { kind: 'claude', account: 'low', pinned: true, setBy: 'person' },
      ])

      yield* kernel.invoke(accountsUseForThread, { thread: 't', account: 'low', release: true })
      assert.strictEqual(yield* select('t'), 'high')
      assert.deepStrictEqual((yield* kernel.invoke(accountsThread, { thread: 't' })).accounts, [
        { kind: 'claude', account: 'high', pinned: false, setBy: 'person' },
      ])
      const missing = yield* Effect.flip(kernel.invoke(accountsUseForThread, { thread: 't', account: 'nobody' }))
      assert.strictEqual(missing._tag, 'AccountNotFound')
    }),
  )

  for (const [words, account, allowed] of [
    ['one account', 'cc-one', 'cc-one'],
    ['a list of one that stops', { ids: ['cc-one'] }, 'cc-one'],
    ['a list that stops', { ids: ['cc-one', 'cc-two'], rest: 'stop' }, 'cc-one, cc-two'],
  ] as const)
    it.effect(`refuses, before anything is stored, an account the agent of the thread may not use: ${words}`, () =>
      Effect.gen(function* () {
        const { choose, release, stored } = yield* threadOfAgent(account)
        const refused = yield* Effect.flip(choose('cc-other'))
        assert(refused._tag === 'InvalidAccount')
        assert.strictEqual(refused.message, `Planner, the agent of this thread, runs only as ${allowed}, so cc-other was not chosen`)
        assert.include(refused.hint, 'Agents')
        assert.deepStrictEqual(yield* stored, [])

        yield* choose('cc-one')
        assert.deepStrictEqual(yield* stored, [{ kind: 'claude', account: 'cc-one', pinned: true, setBy: 'person' }])
        yield* Effect.flip(choose('cc-other'))
        assert.deepStrictEqual(yield* stored, [{ kind: 'claude', account: 'cc-one', pinned: true, setBy: 'person' }], 'a refusal keeps the earlier choice')
        // Letting go never needs the agent's leave: a choice made before the agent was limited must be removable.
        assert.isFalse((yield* release('cc-other')).pinned)
      }),
    )

  it.effect('records whether a person or an agent set the pin: whoever pins last is its author', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-one', kind: 'claude', priority: 0 })
      const asAgent = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.provideService(CurrentInvocation, { participant: { id: 'agent:planner', kind: 'agent' }, scope: {}, correlationId: 'agent-pin' }))

      yield* asAgent(kernel.invoke(accountsUseForThread, { thread: 't', account: 'cc-one' }))
      assert.deepStrictEqual((yield* kernel.invoke(accountsThread, { thread: 't' })).accounts, [
        { kind: 'claude', account: 'cc-one', pinned: true, setBy: 'agent' },
      ])

      yield* kernel.invoke(accountsUseForThread, { thread: 't', account: 'cc-one' })
      assert.deepStrictEqual(
        (yield* kernel.invoke(accountsThread, { thread: 't' })).accounts,
        [{ kind: 'claude', account: 'cc-one', pinned: true, setBy: 'person' }],
        'the person who pins last is the author',
      )
    }),
  )

  it.effect('says when an account a person picked with the model is used instead, and nothing about one nobody picked', () =>
    Effect.gen(function* () {
      const route = { model: 'claude-code/opus', account: 'cc-one', effort: null }
      const picked = yield* threadOfAgent(null, { ...route, pickedBy: 'person' })
      assert.strictEqual((yield* picked.choose('cc-other')).overruledBy, 'cc-one')
      assert.notProperty(yield* picked.choose('cc-one'), 'overruledBy')
      assert.notProperty(yield* picked.choose('cx'), 'overruledBy')
      assert.notProperty(yield* picked.release('cc-other'), 'overruledBy')
      const remembered = yield* threadOfAgent(null, route)
      assert.notProperty(yield* remembered.choose('cc-other'), 'overruledBy')
    }),
  )

  it.effect('takes any account when the agent names none, goes on with the others, or runs on another CLI, and on a thread without it', () =>
    Effect.gen(function* () {
      const open = yield* threadOfAgent({ ids: ['cc-one'], rest: 'any' })
      assert.isTrue((yield* open.choose('cc-other')).pinned)
      const unnamed = yield* threadOfAgent(null)
      assert.isTrue((yield* unnamed.choose('cc-other')).pinned)
      const limited = yield* threadOfAgent('cc-one')
      assert.isTrue((yield* limited.choose('cx')).pinned, 'the agent says nothing about who pays for Codex')
      assert.isTrue((yield* limited.choose('cc-other', 'another')).pinned)
    }),
  )
})
