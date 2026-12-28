import type { AccountChoice, AccountSet } from '@notrecode/runtime-contracts/account-choice'
import { type ModelRoute, providerOf } from './contracts.ts'
import type { Payer, RoutePlan } from './routes-contracts.ts'

interface Expanded {
  readonly accounts: ReadonlyArray<string | null>
  readonly skipped: ReadonlyArray<{ readonly account: string; readonly reason: string; readonly until: number | null }>
}

const skipOf = (payer: Payer) => ({ account: payer.id, reason: payer.reason ?? 'not usable', until: payer.until })
const unusable = (payers: ReadonlyArray<Payer>) => payers.flatMap(payer => (payer.usable ? [] : [skipOf(payer)]))

/**
 * One route's accounts, in the order its calls try them. With no account known for the provider (a key in the
 * environment, a local server) the route keeps what it names and `models.account` decides; otherwise every named
 * account this installation does not know, or cannot use now, is skipped with why, and "any" is every usable one.
 */
const expand = (choice: AccountChoice | undefined, payers: ReadonlyArray<Payer>): Expanded => {
  if (payers.length === 0) {
    if (choice === undefined) return { accounts: [null], skipped: [] }
    if (typeof choice === 'string') return { accounts: [choice], skipped: [] }
    return { accounts: choice.rest === 'any' ? [...choice.ids, null] : choice.ids, skipped: [] }
  }
  const usable = payers.filter(payer => payer.usable).map(payer => payer.id)
  if (choice === undefined) return { accounts: usable, skipped: unusable(payers) }
  const set: AccountSet = typeof choice === 'string' ? { ids: [choice] } : choice
  const named = set.ids.map(id => ({ id, payer: payers.find(payer => payer.id === id) }))
  const skipped = named.flatMap(entry =>
    entry.payer === undefined ? [{ account: entry.id, reason: 'not on this installation', until: null }] : entry.payer.usable ? [] : [skipOf(entry.payer)],
  )
  const kept = named.flatMap(entry => (entry.payer?.usable === true ? [entry.id] : []))
  const ordered = set.order === 'best' ? usable.filter(id => kept.includes(id)) : kept
  if (set.rest !== 'any') return { accounts: ordered, skipped }
  const others = payers.filter(payer => !set.ids.includes(payer.id))
  return { accounts: [...ordered, ...others.flatMap(payer => (payer.usable ? [payer.id] : []))], skipped: [...skipped, ...unusable(others)] }
}

/**
 * What a list of routes tries, in order (`models.routes`): each route's accounts as its own calls, each (model,
 * account) pair once across the list, and the accounts it skips with why. Pure: the payers per provider are read first.
 */
export const planRoutes = (input: { readonly routes: ReadonlyArray<ModelRoute>; readonly payersOf: (provider: string) => ReadonlyArray<Payer> }): RoutePlan => {
  const seen = new Set<string>()
  const attempts: Array<RoutePlan['attempts'][number]> = []
  const skipped: Array<RoutePlan['skipped'][number]> = []
  for (const [route, entry] of input.routes.entries()) {
    const payers = input.payersOf(providerOf(entry.model))
    const expanded = expand(entry.account, payers)
    for (const account of expanded.accounts) {
      const key = `${entry.model}|${account ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      const payer = payers.find(payer => payer.id === account)
      attempts.push({ model: entry.model, account, route, left: payer?.left ?? null, until: payer?.until ?? null })
    }
    for (const skip of expanded.skipped) skipped.push({ model: entry.model, account: skip.account, route, reason: skip.reason, until: skip.until })
  }
  return { attempts, skipped }
}
