import { agentExternalPlanCheck } from '@notrecode/agent-runtime-contracts/accounts'
import { accountsAdd, accountsList, accountsMarkRefused, accountsObserveRateLimits, accountsQuota } from '@notrecode/ai-accounts/contracts'
import { accountsUpdate } from '@notrecode/ai-accounts/panel-contracts'
import { expect, it } from '@effect/vitest'
import { Clock, Effect } from 'effect'
import { accountsKernel, fakeCli, scratch } from '@notrecode/ai-accounts-test/harness'
import { AccountHold } from '../src/hold.ts'
import { ResetRule } from '../src/rule.ts'

it.effect('reads a weekly refusal of the account and lifts it after its reset was used', () =>
  Effect.gen(function* () {
    const { fakeCli: script } = yield* scratch
    const cli = fakeCli(script, { eve: { loggedIn: true, primary: 10, secondary: 99, resetsAtSeconds: 432000 } })
    const { kernel } = yield* accountsKernel({ accounts: { cli } })
    yield* kernel.invoke(accountsAdd, { id: 'eve', kind: 'codex' })
    yield* kernel.invoke(accountsQuota, { account: 'eve' })
    const view = kernel.invoke(accountsList, { kind: 'codex' }).pipe(Effect.map(rows => rows[0]))
    expect(AccountHold.refusedUntil(yield* view)).toBeNull()
    yield* kernel.invoke(accountsMarkRefused, { account: 'eve', refusal: 'quota', message: 'usage limit reached' })
    const quota = (yield* view)?.quota
    expect(AccountHold.refusedUntil(yield* view)).toBe(quota?.windows.find(window => window.kind === 'weekly')?.resetsAt)
    yield* AccountHold.lift(kernel, 'eve')
    expect((yield* view)?.quota?.exhausted).toBe(false)
  }),
)

it.effect('a reached 40 % maximum lets the account go on after the reset, up to 40 % of the new week', () =>
  Effect.gen(function* () {
    const { fakeCli: script } = yield* scratch
    // What Codex reports once the reset is used.
    const cli = fakeCli(script, { eve: { loggedIn: true, primary: 1, secondary: 1, resetsAtSeconds: 604800 } })
    const { kernel } = yield* accountsKernel({ accounts: { cli } })
    yield* kernel.invoke(accountsAdd, { id: 'eve', kind: 'codex' })
    yield* kernel.invoke(accountsUpdate, { account: 'eve', maximumWindow: 'weekly', maximumPercent: 40 })
    const now = yield* Clock.currentTimeMillis
    const used = (usedPercent: number) =>
      kernel.invoke(accountsObserveRateLimits, {
        account: 'eve',
        windows: [{ id: 'secondary', usedPercent, resetsAt: now + 500000000, status: 'allowed' }],
      })
    const stop = kernel
      .invoke(agentExternalPlanCheck, { agent: 'codex', threadId: 't1', account: 'eve', model: 'gpt-6' })
      .pipe(Effect.map(answer => answer.stop?.message ?? null))
    yield* kernel.invoke(accountsQuota, { account: 'eve' })
    yield* used(40)
    expect(yield* stop).toMatch(/40%/)
    const look = {
      now,
      minutes: 5,
      limit: 40,
      week: { usedPercent: 40, refillsAt: now + 500000000 },
      refusedUntil: null,
      news: 'none',
      awaitingDrop: false,
      resets: [{ credit: 'a7', expiresAt: null, tried: false }],
    } as const
    expect(ResetRule.decide(look).why).toBe('week')
    yield* AccountHold.lift(kernel, 'eve')
    expect(yield* stop).toBeNull()
    yield* used(39)
    expect(yield* stop).toBeNull()
    yield* used(40)
    expect(yield* stop).toMatch(/40%/)
  }),
)
