import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, CallerOwner, type Invocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { CallerClaims } from '@notrecode/transport/caller-claim'
import { Effect, Option, Result } from 'effect'
import { accountsAdd, accountsList } from '../src/contracts.ts'
import { accountsUpdate } from '../src/panel-contracts.ts'
import { accountsKernel } from './harness.ts'

const owner: Participant = { id: 'alex', kind: 'human' }
const as = (participant: Participant, scope: Invocation['scope'] = {}) => withInvocation({ participant, scope, correlationId: 'spending' })
const ownerCredential = Effect.provideService(CallerOwner, true)

/** The caller the server makes of a command an agent types in its shell: the owner's token, with the agent it names. */
const shell = Effect.gen(function* () {
  const url = CallerClaims.at('http://127.0.0.1/rpc', { agent: 'claude-code', thread: 't1' })
  const claimed = CallerClaims.of({ url, authenticated: { participant: owner, scope: {}, owner: true } })
  if (Result.isFailure(claimed) || Option.isNone(claimed.success)) return yield* Effect.die('the claim of an agent’s shell did not hold')

  return claimed.success.value
})

const switches = [
  { fields: { allowExtraUsage: true }, flags: '--allow-extra-usage' },
  { fields: { spendCredit: true }, flags: '--spend-credit' },
  { fields: { allowExtraUsage: true, spendCredit: true }, flags: '--allow-extra-usage --spend-credit' },
] as const

/** A Mistral API key: the one kind of account that has both switches. */
const booted = Effect.gen(function* () {
  const { kernel } = yield* accountsKernel()
  yield* kernel.invoke(accountsAdd, { id: 'mistral-key', kind: 'api', provider: 'mistral', secret: 'secret:MISTRAL_KEY' })

  return kernel
})

const stored = (kernel: KernelShape) =>
  Effect.map(kernel.invoke(accountsList, {}), views =>
    views.map(({ account }) => ({ id: account.id, extra: account.allowExtraUsage, credit: account.spendCredit === true })),
  )

const off = [{ id: 'mistral-key', extra: false, credit: false }]

/** What a refused call tells its caller; any other outcome fails the test. */
const refusal = <A, E extends { readonly _tag: string }, R>(call: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const refused: { readonly _tag: string; readonly reason?: unknown } = yield* Effect.flip(call)
    assert.strictEqual(refused._tag, 'OperationDenied')

    return String(refused.reason)
  })

/** Every way to switch spending on, tried by one caller: each is refused, says what the owner runs, and stores nothing. */
const refusedEverywhere = (caller: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const kernel = yield* booted
    for (const { fields, flags } of switches) {
      const refused = yield* refusal(kernel.invoke(accountsUpdate, { account: 'mistral-key', ...fields }).pipe(caller))
      assert.include(refused, `notre accounts update mistral-key ${flags}`)
    }
    const added = yield* refusal(kernel.invoke(accountsAdd, { id: 'cc-b', kind: 'claude', allowExtraUsage: true }).pipe(caller))
    assert.include(added, 'notre accounts update cc-b --allow-extra-usage')
    assert.deepStrictEqual(yield* stored(kernel), off)
  })

describe('switching on spending beyond a plan', () => {
  it.effect('asks a person about an agent maximum and leaves it unset', () =>
    Effect.gen(function* () {
      const kernel = yield* booted
      const asked = yield* Effect.flip(
        kernel
          .invoke(accountsUpdate, { account: 'mistral-key', maximumWindow: 'monthly', maximumPercent: 40 })
          .pipe(as({ kind: 'agent', id: 'helper' }), ownerCredential),
      )
      if (asked._tag !== 'ApprovalRequired') return assert.fail(asked._tag)
      assert.strictEqual(asked.change?.rows[0]?.after, 'Up to 40%')
      assert.isUndefined((yield* kernel.invoke(accountsList, {}))[0]?.account.maximums)
    }),
  )
  it.effect('is refused for an agent, also one the owner started', () =>
    Effect.gen(function* () {
      yield* refusedEverywhere(as({ id: 'agent:helper', kind: 'agent' }))
      yield* refusedEverywhere(as({ id: 'mcp:claude-code', kind: 'mcp', onBehalfOf: owner }))
    }),
  )

  it.effect('is refused for a command an agent types in its shell, though it holds the owner’s token', () =>
    Effect.gen(function* () {
      const { participant, scope } = yield* shell
      yield* refusedEverywhere(effect => effect.pipe(as(participant, scope), ownerCredential))
    }),
  )

  it.effect('is refused for a trigger the owner set, and for a token whose grant names the operation', () =>
    Effect.gen(function* () {
      yield* refusedEverywhere(as({ id: 'nightly', kind: 'human', onBehalfOf: owner }))
      const granted = Effect.provideService(CallerGrant, new Set([accountsUpdate.id, accountsAdd.id]))
      yield* refusedEverywhere(effect => effect.pipe(as({ id: 'guest:1', kind: 'human' }), granted))
      yield* refusedEverywhere(effect => effect.pipe(as({ id: 'agent:helper', kind: 'agent' }), granted))
    }),
  )

  it.effect('is allowed for the owner in person', () =>
    Effect.gen(function* () {
      const kernel = yield* booted
      const person = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(as(owner), ownerCredential)
      yield* kernel.invoke(accountsUpdate, { account: 'mistral-key', allowExtraUsage: true, spendCredit: true }).pipe(person)
      yield* kernel.invoke(accountsAdd, { id: 'cc-b', kind: 'claude', allowExtraUsage: true }).pipe(person)
      assert.deepStrictEqual(yield* stored(kernel), [
        { id: 'mistral-key', extra: true, credit: true },
        { id: 'cc-b', extra: true, credit: false },
      ])
    }),
  )

  it.effect('leaves an agent everything else: both switches off, a new name, labels, and an account without the switch', () =>
    Effect.gen(function* () {
      const kernel = yield* booted
      yield* kernel.invoke(accountsUpdate, { account: 'mistral-key', allowExtraUsage: true, spendCredit: true }).pipe(as(owner))
      const agent = as({ id: 'agent:helper', kind: 'agent', onBehalfOf: owner })
      yield* kernel.invoke(accountsUpdate, { account: 'mistral-key', displayName: 'Work', labels: ['team'] }).pipe(agent)
      assert.deepStrictEqual(yield* stored(kernel), [{ id: 'mistral-key', extra: true, credit: true }], 'a rename leaves the owner’s switches alone')
      yield* kernel.invoke(accountsUpdate, { account: 'mistral-key', allowExtraUsage: false, spendCredit: false }).pipe(agent)
      yield* kernel.invoke(accountsAdd, { id: 'cc-b', kind: 'claude', allowExtraUsage: false }).pipe(agent)
      assert.deepStrictEqual(yield* stored(kernel), [...off, { id: 'cc-b', extra: false, credit: false }])
    }),
  )

  it.effect('never copies a crafted account name into the command the owner is asked to run', () =>
    Effect.gen(function* () {
      const kernel = yield* booted
      const crafted = kernel.invoke(accountsUpdate, { account: 'mistral-key; rm -rf ~', allowExtraUsage: true })
      const refused = yield* refusal(crafted.pipe(as({ id: 'agent:helper', kind: 'agent' })))
      assert.include(refused, 'notre accounts update <account> --allow-extra-usage')
      assert.notInclude(refused, 'rm -rf')
    }),
  )
})
