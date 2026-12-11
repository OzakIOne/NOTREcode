import type { AccountView, Quota, QuotaWindow, Skipped } from './contracts.ts'
import { quotaResetLabel } from './quota-reset-label.ts'

/**
 * The decision a strict external lease needs and `accounts.select` alone cannot make: routing skips an account it knows
 * is spent, but it also lets an account with no reading, an old reading or an unknown quota through. A strict turn has
 * no ambient login to fall back on, so the headroom must be proven from the account's own reading, and a refusal names
 * the reset that makes an account ready again instead of hiding it.
 */

/** The windows a subscription plan bills against; a `model` allowance never decides the whole account. */
const planKinds: ReadonlySet<QuotaWindow['kind']> = new Set(['session', 'weekly', 'monthly'])

const planWindows = (quota: Quota) => quota.windows.filter(window => planKinds.has(window.kind))

/** A window whose reset already passed describes a period that is over: it neither blocks nor sets the headroom. */
const running = (windows: ReadonlyArray<QuotaWindow>, now: number) => windows.filter(window => window.resetsAt === null || window.resetsAt > now)

/**
 * The moments that hold an account: the reset of every running plan window it has spent, and the exhaustion routing
 * already recorded from a CLI's own refusal. Only a future timestamp counts, so an exhausted account that names no reset
 * holds for no known time and yields no timer.
 */
const holds = (quota: Quota, now: number): ReadonlyArray<number> => {
  const spent = running(planWindows(quota), now).flatMap(window => (window.usedPercent >= 100 && window.resetsAt !== null ? [window.resetsAt] : []))
  const recorded = quota.exhausted && quota.exhaustedUntil !== null && quota.exhaustedUntil > now ? [quota.exhaustedUntil] : []
  return [...spent, ...recorded].filter(until => until > now)
}

/**
 * A reading taken before a plan window's reset describes the period that ended, not the new one: the headroom it shows
 * says nothing about now, so it is stale however recently it was read.
 */
const pastAReset = (quota: Quota, now: number) =>
  planWindows(quota).some(window => window.resetsAt !== null && window.resetsAt > quota.checkedAt && window.resetsAt <= now)

export interface StrictReading {
  readonly view: AccountView
  readonly now: number
  /** Past this, a quota reading no longer proves headroom (the plugin's `quotaTtlMs`). */
  readonly quotaTtlMs: number
  /**
   * The Vibe login the turn was claimed to run (`agent-runtimes.auth`), when the caller named one: `oidc` admits only a
   * profile whose own status names that browser sign-in, `cli` keeps a profile key. Absent: every kind's own rules.
   */
  readonly vibeAuth?: 'oidc' | 'cli' | undefined
}

export type StrictAccount =
  | { readonly _tag: 'Eligible'; readonly id: string; readonly quota: 'known' | 'unreported' }
  /** Otherwise eligible, but every plan window is spent: this account is ready again at `resetAt`. */
  | { readonly _tag: 'Held'; readonly id: string; readonly resetAt: number; readonly reason: string }
  | {
      readonly _tag: 'Ineligible'
      readonly skipped: Skipped
      /** The way out this account itself needs, when the reason has one a caller cannot infer (its sign-in does). */
      readonly hint?: string
    }

/**
 * Require a signed-in profile and either fresh plan headroom or an explicit lack of quota reporting. A failed read is
 * not the lack of a reporting capability; a provider refusal still holds the account even with no plan windows.
 */
export const strictAccount = (reading: StrictReading): StrictAccount => {
  const { view, now } = reading
  const id = view.account.id
  const skip = (reason: string): StrictAccount => ({ _tag: 'Ineligible', skipped: { account: id, reason } })
  if (!view.account.enabled) return skip('disabled; enable it with accounts.enable')
  const auth = view.auth
  if (auth === null) return skip('no status reading yet; check it with accounts.status')
  if (auth.state === 'unauthenticated') return skip(`signed out: ${auth.detail}`)
  if (auth.state !== 'authenticated') return skip(`sign-in unknown: ${auth.detail}`)
  // A turn claimed for one login is only certified by a reading of that login: a key, or a method nobody named, is
  // evidence of a different sign-in, so OIDC never takes it (a dual-mode profile included).
  if (reading.vibeAuth === 'oidc' && auth.method !== 'vibe-oidc')
    return {
      _tag: 'Ineligible',
      skipped: { account: id, reason: `signed in with ${auth.method ?? 'a sign-in nobody named'}, and this turn runs Vibe's OIDC sign-in` },
      hint: `Sign ${id} in with browser sign-in (\`mao accounts login ${id}\`, or \`VIBE_CLI_OIDC_ENABLED=1 vibe --setup\` on its account host), then read it again with accounts.refresh: a key login is not proof of the subscription sign-in this turn needs.`,
    }
  const quota = view.quota
  if (quota === null) return skip('no quota reading yet; read it with accounts.quota')
  if (quota.state === 'unknown') return skip(`quota unknown${quota.reason === null ? '' : `: ${quota.reason}`}`)
  const held = holds(quota, now)
  if (held.length > 0) {
    const resetAt = Math.max(...held)
    return {
      _tag: 'Held',
      id,
      resetAt,
      reason: `quota exhausted until ${quotaResetLabel(view.account.kind, resetAt)}${quota.reason === null ? '' : ` (${quota.reason})`}`,
    }
  }
  if (pastAReset(quota, now))
    return skip(`a plan window reset after its last reading (${new Date(quota.checkedAt).toISOString()}); refresh it with accounts.refresh`)
  if (now - quota.checkedAt >= reading.quotaTtlMs)
    return skip(`quota reading from ${new Date(quota.checkedAt).toISOString()} is stale; refresh it with accounts.refresh`)
  if (quota.exhausted) return skip(quota.reason ?? 'quota exhausted and no reset is known; wait for a reset or add another account')
  if (quota.state === 'unreported') return { _tag: 'Eligible', id, quota: quota.state }
  if (quota.remainingPercent === null) return skip('its last reading has no plan window, so no headroom is proven; read it with accounts.quota')
  if (quota.remainingPercent <= 0) return skip(quota.reason ?? 'no plan headroom left')
  return { _tag: 'Eligible', id, quota: quota.state }
}

export interface StrictVerdict {
  /** The ids routing may pick from, in the store's own order; every other candidate is excluded from the ranking. */
  readonly eligible: ReadonlyArray<string>
  /** Every account that is not eligible, with the reason a refusal lists. */
  readonly skipped: ReadonlyArray<Skipped>
  /**
   * The earliest moment an otherwise eligible account is ready again, or null while none is a confirmed finite quota
   * hold. Several spent accounts answer the soonest one; within one account the latest of its own blockers wins.
   */
  readonly resetAt: number | null
  /** The way out the first skipped account itself needs, when its reason has one (its sign-in, not its quota). */
  readonly hint: string | null
}

/** The strict verdict over every candidate of one kind on one host. */
export const strictQuota = (readings: ReadonlyArray<StrictReading>): StrictVerdict => {
  const states = readings.map(strictAccount)
  const holds = states.flatMap(state => (state._tag === 'Held' ? [state.resetAt] : []))
  return {
    eligible: states.flatMap(state => (state._tag === 'Eligible' ? [state.id] : [])),
    skipped: states.flatMap(state =>
      state._tag === 'Ineligible' ? [state.skipped] : state._tag === 'Held' ? [{ account: state.id, reason: state.reason }] : [],
    ),
    resetAt: holds.length === 0 ? null : Math.min(...holds),
    hint: states.flatMap(state => (state._tag === 'Ineligible' && state.hint !== undefined ? [state.hint] : []))[0] ?? null,
  }
}
