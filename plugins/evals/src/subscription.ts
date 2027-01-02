import { accountsList } from '@notrecode/ai-accounts/contracts'
import { localParticipant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type PersonGateStep, PersonGate } from '@notrecode/runtime-contracts/person-only'
import { Context, Effect, Option } from 'effect'

/**
 * Whether a call that plays or judges spends only a subscription's quota, never money. The owner's own agent in full access
 * may start such a call; one billed per use stays a person's step (plans/work/person-gate.md).
 */

/** The account kinds whose CLI spends the plan's quota. An opencode CLI can run a model billed per use, so it is money. */
const subscriptionKinds: ReadonlySet<string> = new Set(['claude', 'codex'])

/** The routes of a call: a judge, a configuration or a player, each on an account or on a model billed per use. */
type Route = { readonly account?: string | undefined }

/** The accounts as AI accounts holds them, read as the server; none when it is not loaded or cannot be read. */
const accountKinds = Effect.gen(function* () {
  const kernel = yield* Kernel
  if (Option.isNone(yield* Effect.option(kernel.operation(accountsList.id)))) return new Map<string, string>()
  const views = yield* kernel.invoke(accountsList, {})

  return new Map(views.map(({ account }) => [account.id, account.kind]))
}).pipe(
  withInvocation({ participant: localParticipant, scope: {}, correlationId: 'evals-subscription' }),
  Effect.orElseSucceed(() => new Map<string, string>()),
)

/**
 * Whether every route runs on a claude or codex account. A route with no account, on an account of another kind, or on an
 * account nobody holds, is billed per use: money. No route at all is money too.
 */
export const onSubscription = Effect.fn('evals on subscription')(function* (routes: ReadonlyArray<Route>) {
  if (routes.length === 0) return false
  const kinds = yield* accountKinds

  return routes.every(route => route.account !== undefined && subscriptionKinds.has(kinds.get(route.account) ?? ''))
})

/** Whether a turn of the call being told about has started: the runner marks it before it spends anything. */
const Spending = Context.Reference<{ spent: boolean } | null>('notrecode/EvalsSpending', { defaultValue: () => null })

/** Marks that the call being told about spends from now on: a turn on an account or a model is about to start. */
export const markSpent = Effect.gen(function* () {
  const box = yield* Spending
  if (box !== null) box.spent = true
})

/**
 * Runs `work` and tells the owner once something was spent on the subscription: after a success, a failure or a stop
 * halfway. A call that ended before any turn (a refusal, a dry run) spent nothing and tells nobody.
 */
export const tellOnceSpent =
  (input: { readonly subscription: boolean; readonly step: PersonGateStep }) =>
  <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const box = { spent: false }

      return work.pipe(
        Effect.provideService(Spending, box),
        Effect.onExit(() => (input.subscription && box.spent ? PersonGate.tell(input.step) : Effect.void)),
      )
    })
