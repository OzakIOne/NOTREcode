import { type AccountView, accountsQuota } from '@notrecode/ai-accounts/contracts'
import { accountsClearRefusal } from '@notrecode/ai-accounts/panel-contracts'
import type { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'

/** The hold a provider's quota refusal puts on an account: the recorded end is all that says which window was refused. */
export class AccountHold {
  static readonly refusedUntil = (view: AccountView | undefined) => (view?.quota?.exhausted ? view.quota.exhaustedUntil : null)
  /** After a used reset the week is free again, but the recorded refusal would keep the account out until its old end. */
  static readonly lift = Effect.fn('codex-resets lift')(function* (kernel: typeof Kernel.Service, account: string) {
    yield* kernel.invoke(accountsClearRefusal, { account })
    yield* kernel.invoke(accountsQuota, { account })
  })
}
