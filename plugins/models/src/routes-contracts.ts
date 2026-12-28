import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { Count, ModelRoute } from './contracts.ts'

/**
 * What a list of routes would try right now (`models.routes`) and the accounts behind it (`models.payers`): kept out of
 * `./contracts` so the page shell, which reads that module at boot, does not carry them; the Agents panel loads them.
 */

/**
 * One account that can pay for a provider's models here: usable now, or skipped with a short why (`spent`, `signed out`)
 * and when it comes back, if known. A usable account whose tightest running plan window rounds to 0% left names that
 * window's reset in `until` too: routing still tries it (it waits for 100%), while the page reads 0% as limit reached.
 */
export const Payer = Schema.Struct({
  id: Schema.String,
  usable: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
  until: Schema.NullOr(Count),
  /** The least share of its plan windows it has left, 0–100, when its quota was read. */
  left: Schema.NullOr(Schema.Number),
})
export type Payer = typeof Payer.Type

/**
 * Every account that can pay for a provider's models on this installation, best first: what an "any account" route
 * tries, in order. The default reads `models.accounts` in its order; an account plugin (`@notrecode/ai-accounts`)
 * contributes a stronger impl that ranks by quota and skips signed-out and spent accounts. Ids only, never a key.
 */
export const modelsPayers = defineOperation({
  id: 'models.payers',
  kind: 'query',
  description: "The accounts that can pay for a provider's models here, best first, each usable or skipped with why. Ids only, never a key.",
  input: Schema.Struct({ provider: Schema.String }),
  output: Schema.Array(Payer),
  matchKey: input => input.provider,
})

/** One call a route list plans: the model, the account pinned for it (`null`: `models.account` picks), its route. */
export const RouteAttemptPlan = Schema.Struct({
  model: Schema.String,
  account: Schema.NullOr(Schema.String),
  route: Count,
  /** What the paying account has left of its plan, 0–100, when known (DSH's picker shows it beside each account). */
  left: Schema.NullOr(Schema.Number),
  /** When the attempt's tightest plan window that rounds to 0% left resets, when one does; else null. */
  until: Schema.NullOr(Count),
})
export type RouteAttemptPlan = typeof RouteAttemptPlan.Type

/** An account a route names or would reach that this call will not try, and why. */
const RouteSkip = Schema.Struct({ model: Schema.String, account: Schema.String, route: Count, reason: Schema.String, until: Schema.NullOr(Count) })

export const RoutePlan = Schema.Struct({ attempts: Schema.Array(RouteAttemptPlan), skipped: Schema.Array(RouteSkip) })
export type RoutePlan = typeof RoutePlan.Type

/**
 * What a list of routes would try right now, in order: each route expanded into one attempt per paying account (any,
 * one, several in order or best first, then any other), each (model, account) pair once, and every named or known
 * account it skips with why. `models.invoke` follows this plan for a request's `routes`; the Agents panel's "Likely
 * next" and `notre models routes` read it.
 */
export const modelsRoutes = defineOperation({
  id: 'models.routes',
  kind: 'query',
  exposure: ['ui'],
  description:
    'Plans which model and account each call of a route list tries right now, in order, and which accounts it skips and why (not on this installation, signed out, spent). Reads account state only; spends no tokens.',
  input: Schema.Struct({ routes: Schema.Array(ModelRoute) }),
  output: RoutePlan,
})
