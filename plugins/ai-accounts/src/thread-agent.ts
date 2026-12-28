import { accountsOfProfile } from '@notrecode/agent-runtime-contracts/profile-accounts'
import type { ModelUse } from './contracts.ts'
import { isLoaded, Kernel } from '@notrecode/kernel/kernel-service'
import { AccountChoice } from '@notrecode/runtime-contracts/account-choice'
import { configResolve, resolveSetting } from '@notrecode/runtime-contracts/config-resolve'
import { RoutePickedBy } from '@notrecode/runtime-contracts/route-pick'
import { Effect, Option, Schema } from 'effect'

/** What this plugin reads of `agents.get`: the agents belong to the agent loop, which it does not depend on. */
const PayingAgent = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  harness: Schema.optionalKey(Schema.NullOr(Schema.String)),
  model: Schema.NullOr(Schema.String),
  account: Schema.optionalKey(Schema.NullOr(AccountChoice)),
  fallbacks: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        model: Schema.String,
        account: Schema.optionalKey(AccountChoice),
        harness: Schema.optionalKey(Schema.String),
        enabled: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
})

/**
 * The only accounts the thread's own agent may run as on one of `runtimes`, or null when it may use any: the thread has
 * no agent, the agent names no account for that CLI, or it goes on with every other one (`rest: 'any'`).
 */
export const accountsAgentStopsAt = Effect.fn('thread agent accounts')(function* (threadId: string, runtimes: ReadonlyArray<string>) {
  const chosen = yield* resolveSetting({ key: 'agent-loop.agent', threadId, schema: Schema.String, threadOnly: true })
  if (Option.isNone(chosen)) return null
  const kernel = yield* Kernel
  // An agent deleted since limits nothing: its next turn is refused by the runtime, which says so.
  const read = yield* kernel.invokeEncoded('agents.get', { id: chosen.value }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(PayingAgent)), Effect.option)
  if (Option.isNone(read)) return null
  const agent = read.value
  for (const runtime of runtimes) {
    const { account, accounts } = accountsOfProfile(agent, runtime)
    const ids = account === undefined ? (accounts?.rest === 'any' ? undefined : accounts?.ids) : [account]
    if (ids !== undefined) return { agent: agent.name ?? agent.id, ids }
  }

  return null
})

/** What this plugin reads of the route a thread keeps: the account a person picked with its model. */
const PickedAccount = Schema.Struct({ model: Schema.String, account: Schema.NullOr(Schema.String), pickedBy: Schema.optionalKey(RoutePickedBy) })

/**
 * The account a person picked in the thread's model picker for one of `runtimes`, or null: its turns run on that one
 * whatever account is chosen for the thread. An account nobody picked leads nothing.
 */
export const accountPickedInRoute = Effect.fn('thread picked account')(function* (threadId: string, runtimes: ReadonlyArray<string>) {
  const kept = yield* resolveSetting({ key: 'agent-loop.modelRoute', threadId, schema: PickedAccount, threadOnly: true })
  if (Option.isNone(kept) || kept.value.pickedBy !== 'person') return null

  return runtimes.some(runtime => kept.value.model.startsWith(`${runtime}/`)) ? kept.value.account : null
})

const PayingAgents = Schema.Array(PayingAgent)
const ModelPick = Schema.Union([PickedAccount, Schema.String])
const ThreadPage = Schema.Struct({ threads: Schema.Array(Schema.Struct({ id: Schema.String })), next: Schema.NullOr(Schema.String) })

/** Only removal pays for this scan. Read local picks, never an inherited default once per thread. */
export const modelUsers = Effect.fn('account model users')(function* (account: string, model: string, runtimes: ReadonlyArray<string>) {
  const kernel = yield* Kernel
  const users: Array<typeof ModelUse.Type> = []
  /** A route that names a harness of another kind runs this model id elsewhere: the bare id is another model there. */
  const matches = (id: string | null, payer?: AccountChoice | null, harness?: string | null) =>
    (harness == null || harness === '' || runtimes.includes(harness)) &&
    (id === model || runtimes.some(runtime => id === runtime + '/' + model)) &&
    (payer == null || (typeof payer === 'string' ? payer === account : payer.rest === 'any' || payer.ids.includes(account)))
  if (yield* isLoaded(kernel, 'agents.list')) {
    const agents = yield* kernel.invokeEncoded('agents.list', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(PayingAgents)))
    for (const agent of agents) {
      if (matches(agent.model, agent.account, agent.harness)) users.push({ kind: 'agent', id: agent.id, setting: 'Default model' })
      agent.fallbacks?.forEach((route, index) => {
        if (matches(route.model, route.account, route.harness ?? agent.harness))
          users.push({ kind: 'agent', id: agent.id, setting: 'Fallback ' + String(index + 1) })
      })
    }
  }
  if (!(yield* isLoaded(kernel, configResolve.id))) return users
  const pick = Effect.fn('read model pick')(function* (threadId?: string) {
    for (const key of ['agent-loop.modelRoute', 'agent-loop.defaultModel']) {
      const setting = yield* kernel.invoke(configResolve, threadId === undefined ? { key } : { key, threadId })
      if (setting.value === null || (threadId !== undefined && setting.source !== 'thread')) continue
      const route = yield* Schema.decodeUnknownEffect(ModelPick)(setting.value)

      return typeof route === 'string' ? matches(route) : matches(route.model, route.account)
    }

    return false
  })
  if (yield* pick()) users.push({ kind: 'default', id: '', setting: 'Default model' })
  if (yield* isLoaded(kernel, 'threads.list')) {
    let cursor: string | null = null
    do {
      const page: typeof ThreadPage.Type = yield* kernel
        .invokeEncoded('threads.list', { localOnly: true, includeArchived: true, limit: 200, ...(cursor === null ? {} : { cursor }) })
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(ThreadPage)))
      const found = yield* Effect.filter(page.threads, thread => pick(thread.id), { concurrency: 4 })
      for (const thread of found) users.push({ kind: 'thread', id: thread.id, setting: 'Model' })
      cursor = page.next
    } while (cursor !== null)
  }

  return users
})
