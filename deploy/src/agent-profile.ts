import type { DurableObjectStorage } from '@cloudflare/workers-types'
import { agentLoopPlugin } from '@notrecode/agent-loop'
import { budgetsPlugin, type Budget } from '@notrecode/budgets'
import type { EventBus } from '@notrecode/events-bus'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { envSecrets, modelsConfig, modelsPlugin, openAiCompatibleProvider, type Price, type Secrets } from '@notrecode/models'
import { runsPlugin } from '@notrecode/runs'
import { ConfigProvider, Effect, Layer, Option, Record, Schema } from 'effect'
import { FetchHttpClient, type HttpClient } from 'effect/http'
import type { SqlClient } from 'effect/sql'
import { agentUsagePlugin } from './agent-usage.ts'
import { pairingEnabled, pairingExposedOperations, type PairingProfileEnv, workerPairingPlugins } from './pairing-profile.ts'
import type { RelayBinding } from './relay-socket.ts'
import { sameToken } from '@notrecode/runtime-contracts/tokens'
import { makeWorkerApp, workerExposedOperations } from './worker-app.ts'

/**
 * The agent loop as an opt-in of this deployment profile, and the limits a deployment must set before it may run.
 *
 * Off unless `NOTRECODE_AGENT_LOOP` is `on`: a Worker serves threads and nothing else. Turned on, it refuses to start
 * while any of its three limits — model calls a day, dollars a day, minutes for one run — or the price of the model it
 * may call is missing, and its answer names the setting. A limit nobody had to set is a limit that is not there.
 *
 * A deployment that leaves it off still carries the loop's code in its bundle (one entry point cannot import half a
 * module) but registers none of its plugins, calls no model and exposes no agent operation.
 */

/** The three limits, as the ids of the budgets they become. */
const agentBudgetIds = { calls: 'agent-calls-a-day', spend: 'agent-spend-a-day', turn: 'agent-turn-time' } as const

/** What one deployment binds. The model's address and key are the pair the local proof already uses. */
export interface AgentProfileEnv {
  readonly NOTRECODE_AGENT_LOOP?: string | undefined
  /** `inference/<name>`; default `inference/small`, the provider this profile configures. */
  readonly AGENT_MODEL?: string | undefined
  /** Any server that speaks the OpenAI chat protocol. */
  readonly INFERENCE_URL?: string | undefined
  /** Bound as a secret at deploy time; never a value in the source. */
  readonly INFERENCE_KEY?: string | undefined
  readonly AGENT_MAX_CALLS?: string | undefined
  readonly AGENT_MAX_SPEND_USD?: string | undefined
  readonly AGENT_MAX_TURN_MINUTES?: string | undefined
  /** JSON: `{ "inference/small": { "input": 0.2, "output": 0.6 } }`, dollars per million tokens. */
  readonly AGENT_MODEL_PRICES?: string | undefined
}

interface AgentLimits {
  /** Model calls one day may make. */
  readonly callsPerDay: number
  /** Micro-dollars one day may spend. */
  readonly spendMicrosPerDay: number
  /** Milliseconds one run may take. */
  readonly turnMillis: number
  /** Micro-dollars per million tokens, by model id. */
  readonly prices: Readonly<Record<string, Price>>
}

type HostServices = SqlClient.SqlClient | EventBus
type ModelServices = Secrets | HttpClient.HttpClient

/** What a deployment's settings make of the loop: off, on with its limits, or refused with the sentences to act on. */
type AgentProfile =
  | { readonly _tag: 'Off' }
  | {
      readonly _tag: 'On'
      readonly model: string
      readonly limits: AgentLimits
      readonly plugins: ReadonlyArray<Plugin<HostServices>>
      readonly expose: ReadonlyArray<string>
    }
  | { readonly _tag: 'Refused'; readonly message: string }

/** A sentence naming one setting and what to put in it. */
interface Refusal {
  readonly message: string
}

/** Whether a read answered with a setting to fix instead of a value, narrowing the union it came from. */
const refusedBecause = (read: unknown): read is Refusal => typeof read === 'object' && read !== null && 'message' in read

const DEFAULT_MODEL = 'inference/small'
const providerId = 'inference'

/** One answer names every setting to fix, so a deployment is not fixed one redeploy at a time. */
const collectRefusals = (parts: ReadonlyArray<Refusal | undefined>): string | undefined => {
  const messages = parts.flatMap(part => (part === undefined ? [] : [part.message]))
  return messages.length === 0 ? undefined : `${messages.join(' ')} Set them and start again: the loop answers nothing before that.`
}

const missing = (setting: string, what: string): Refusal => ({ message: `${setting} is missing: set it to ${what}.` })

/** Names what the setting must be, never what it held: a value typed into a setting may be a key. */
const unreadable = (setting: string, what: string): Refusal => ({
  message: `${setting} is not ${what}; check it.`,
})

/** One required whole number, at least `least`. */
const wholeSetting = (raw: string | undefined, setting: string, what: string, least: number): number | Refusal => {
  const text = raw?.trim() ?? ''
  if (text === '') return missing(setting, what)
  const value = Number(text)
  return Number.isInteger(value) && value >= least ? value : unreadable(setting, what)
}

/** One required number above zero, written in the setting's own unit, as the whole count of its base unit. */
const amountSetting = (raw: string | undefined, setting: string, what: string, toBase: (value: number) => number): number | Refusal => {
  const text = raw?.trim() ?? ''
  if (text === '') return missing(setting, what)
  const value = Number(text)
  if (!Number.isFinite(value) || value <= 0) return unreadable(setting, what)
  const base = Math.round(toBase(value))
  return base >= 1 ? base : unreadable(setting, what)
}

const PricesSetting = Schema.Record(
  Schema.String,
  Schema.Struct({
    /** Dollars per million tokens. */
    input: Schema.Finite.check(Schema.isGreaterThan(0)),
    output: Schema.Finite.check(Schema.isGreaterThan(0)),
  }),
)

const pricesWhat = 'a JSON map of model id to its price in dollars per million tokens, like {"inference/small":{"input":0.2,"output":0.6}}'

/**
 * The price table a spending limit needs, as the catalog counts it: micro-dollars per million tokens. A model left out
 * is priced at nothing by every provider, so the budget over it could never hold — hence required, hence refused.
 */
const pricesSetting = (raw: string | undefined, model: string): Readonly<Record<string, Price>> | Refusal => {
  const text = raw?.trim() ?? ''
  if (text === '') return missing('AGENT_MODEL_PRICES', `${pricesWhat}, with an entry for ${model}`)
  const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(PricesSetting))(text))
  if (decoded === undefined) return unreadable('AGENT_MODEL_PRICES', pricesWhat)
  const prices = Record.map(decoded, price => ({
    inputPerMillion: Math.round(price.input * 1_000_000),
    outputPerMillion: Math.round(price.output * 1_000_000),
  }))
  const entry = Object.keys(prices).length === 0 ? undefined : prices[model]
  if (entry === undefined)
    return { message: `AGENT_MODEL_PRICES has no price for ${model}: a call to it would cost nothing counted, so a spending limit over it would never hold.` }
  return prices
}

/**
 * The three limits as budgets, so `budgets.list` and `budgets.status` read every one of them. The day's calls are held by
 * `./agent-usage.ts`, one place per call, refused before the model is asked: a budget totals rows that land after the
 * call, so at 100 % a calls budget would pause the very run that made the day's last call. Its thresholds sit above 100 %
 * for that reason (`plugins/goals` does the same for a fire it must let finish); the gate is what stops a call.
 */
const budgetsOf = (limits: AgentLimits): ReadonlyArray<Budget> => [
  {
    id: agentBudgetIds.calls,
    scope: 'installation',
    metric: 'calls',
    window: 'day',
    limit: limits.callsPerDay,
    alertPercent: 1_000,
    pausePercent: 1_000,
  },
  { id: agentBudgetIds.spend, scope: 'installation', metric: 'costMicros', window: 'day', limit: limits.spendMicrosPerDay },
  { id: agentBudgetIds.turn, scope: 'run', metric: 'wallMillis', window: 'run', limit: limits.turnMillis },
]

/** Gives a plugin's setup the services the Durable Object profile has no layer for. */
const withServices = (plugin: Plugin<HostServices | ModelServices>, services: Layer.Layer<ModelServices>): Plugin<HostServices> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

/** What a deployment with the loop reaches: the turn, its run, its thread's messages, and the limits in force. */
const agentExposedOperations: ReadonlyArray<string> = ['agent.run', 'runs.get', 'messages.list', 'budgets.list', 'budgets.status']

/**
 * What a deployment's settings make of the loop, read once per object: off, on with its plugins and limits, or refused
 * with every setting that is missing or unreadable, named.
 */
const agentProfileFromEnv = (env: AgentProfileEnv, tools: ReadonlyArray<string> = []): AgentProfile => {
  if ((env.NOTRECODE_AGENT_LOOP ?? '').trim().toLowerCase() !== 'on') return { _tag: 'Off' }
  const model = (env.AGENT_MODEL ?? '').trim() === '' ? DEFAULT_MODEL : (env.AGENT_MODEL ?? '').trim()
  const address = (env.INFERENCE_URL ?? '').trim()
  const calls = wholeSetting(env.AGENT_MAX_CALLS, 'AGENT_MAX_CALLS', 'a whole number of model calls a day, at least 1', 1)
  const spend = amountSetting(env.AGENT_MAX_SPEND_USD, 'AGENT_MAX_SPEND_USD', 'a number of dollars a day above 0', dollars => dollars * 1_000_000)
  const turn = amountSetting(env.AGENT_MAX_TURN_MINUTES, 'AGENT_MAX_TURN_MINUTES', 'a number of minutes above 0', minutes => minutes * 60_000)
  const prices = pricesSetting(env.AGENT_MODEL_PRICES, model)
  const refused = collectRefusals([
    model.startsWith(`${providerId}/`)
      ? undefined
      : { message: `AGENT_MODEL is "${model}", which is not a ${providerId}/<name> model: this profile calls one address, for one provider.` },
    address === '' ? missing('INFERENCE_URL', 'the address of the server that answers model calls') : undefined,
    (env.INFERENCE_KEY ?? '').trim() === '' ? missing('INFERENCE_KEY', 'its API key, bound as a secret at deploy time') : undefined,
    refusedBecause(calls) ? calls : undefined,
    refusedBecause(spend) ? spend : undefined,
    refusedBecause(turn) ? turn : undefined,
    refusedBecause(prices) ? prices : undefined,
  ])
  if (refused !== undefined) return { _tag: 'Refused', message: refused }
  if (refusedBecause(calls) || refusedBecause(spend) || refusedBecause(turn) || refusedBecause(prices))
    return { _tag: 'Refused', message: 'the loop’s limits could not be read; check them and start again.' }
  const limits: AgentLimits = { callsPerDay: calls, spendMicrosPerDay: spend, turnMillis: turn, prices }
  const settings = modelsConfig({
    accounts: [{ id: 'worker', provider: providerId, apiKey: 'secret:INFERENCE_KEY', baseUrl: address }],
    retry: { retries: 0 },
    prices: limits.prices,
  })
  const config = ConfigProvider.layer(ConfigProvider.fromUnknown({ INFERENCE_KEY: env.INFERENCE_KEY }))
  const services: Layer.Layer<ModelServices> = Layer.mergeAll(envSecrets, FetchHttpClient.layer, config, Layer.orDie(settings))
  const provider = openAiCompatibleProvider({
    id: providerId,
    baseUrl: address,
    catalog: [{ name: model.slice(providerId.length + 1), price: prices[model] }],
    listModels: false,
  })
  return {
    _tag: 'On',
    model,
    limits,
    plugins: [
      runsPlugin(),
      // What each call spent, so the budgets below read dollars and calls rather than only the estimate of a call.
      withServices(agentUsagePlugin({ callsPerDay: limits.callsPerDay }), services),
      withServices(modelsPlugin(), services),
      withServices(provider, services),
      withServices(budgetsPlugin({ budgets: budgetsOf(limits) }), services),
      withServices(
        agentLoopPlugin({
          // A turn never makes more calls than a whole day allows, so one run cannot outrun the day's limit. The agent
          // gets the tools the profile names, and none by default.
          agents: [{ id: 'default', model, tools: [...tools], deferredTools: [], maxSteps: limits.callsPerDay }],
        }),
        services,
      ),
    ],
    expose: agentExposedOperations,
  }
}

/** The bearer a request presents, read the way the transport reads it. */
const bearerOf = (request: Request): string | undefined => {
  const header = request.headers.get('authorization') ?? ''
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined
}

export interface ProfileAppOptions {
  readonly env: AgentProfileEnv & PairingProfileEnv
  /** The `RELAY` binding; pairing (`NOTRECODE_PAIRING=on`) dials the object's own relay room through it. */
  readonly relay?: RelayBinding | undefined
  readonly storage: DurableObjectStorage
  /** The secret binding value; empty refuses every request, so a missing secret fails closed instead of open. */
  readonly token: string
  readonly participantId?: string | undefined
  readonly probe?: boolean | undefined
  /** The commit id the deployment was built from, answered on `GET /health`. */
  readonly build?: string | undefined
  /** Composed after the loop's own plugins, for a profile that adds more. */
  readonly additionalPlugins?: ReadonlyArray<Plugin<HostServices>> | undefined
  /** Operation ids the loop's default agent may call as tools. None by default. */
  readonly agentTools?: ReadonlyArray<string> | undefined
}

export interface ProfileApp {
  readonly handler: (request: Request) => Promise<Response>
}

/**
 * The Fetch app one Durable Object serves: threads, plus the loop's plugins and operations when the deployment opted in.
 * Opted in without its limits, the token's holder is answered 503 with the settings to set — readable where it is
 * deployed instead of being a start-up failure nobody sees — and everybody else gets the answer a stranger gets today.
 *
 * `additionalPlugins` is composed after the loop's own, for a profile that adds more; the operations they expose stay
 * private unless `expose` names them.
 */
export const makeProfileApp = (options: ProfileAppOptions): ProfileApp => {
  const profile = agentProfileFromEnv(options.env, options.agentTools)
  // Pairing needs the relay binding: without it there is no room to pair through, so it stays off.
  const pairing =
    pairingEnabled(options.env) && options.relay !== undefined
      ? {
          plugins: workerPairingPlugins({ relay: options.env.NOTRECODE_RELAY_URL?.trim() || undefined, binding: options.relay }),
          expose: pairingExposedOperations,
        }
      : { plugins: [], expose: [] }
  const devices = pairing.plugins.length === 0 ? undefined : { exposure: workerExposedOperations }
  const plain = () =>
    makeWorkerApp({
      storage: options.storage,
      token: options.token,
      ...(options.participantId === undefined ? {} : { participantId: options.participantId }),
      ...(options.probe === undefined ? {} : { probe: options.probe }),
      ...(options.build === undefined ? {} : { build: options.build }),
      additionalPlugins: pairing.plugins,
      expose: [...workerExposedOperations, ...pairing.expose],
      devices,
    })
  if (profile._tag === 'Refused') {
    // Only the token's holder learns which setting to fix: anybody else gets the answer they get today, so a stranger
    // cannot read a deployment's configuration out of its refusals. An empty token refuses everybody, as it does now.
    const threads = plain()
    const body = JSON.stringify({ _tag: 'AgentProfileRefused', message: profile.message })
    return {
      handler: request =>
        sameToken(bearerOf(request) ?? '', options.token)
          ? Promise.resolve(new Response(body, { status: 503, headers: { 'content-type': 'application/json' } }))
          : threads.handler(request),
    }
  }
  if (profile._tag === 'Off') {
    // One app per object: its kernel, and the plugin scope pairing keeps its host socket in, outlive one request.
    const app = plain()
    return { handler: request => app.handler(request) }
  }
  const app = makeWorkerApp({
    storage: options.storage,
    token: options.token,
    ...(options.participantId === undefined ? {} : { participantId: options.participantId }),
    ...(options.probe === undefined ? {} : { probe: options.probe }),
    ...(options.build === undefined ? {} : { build: options.build }),
    additionalPlugins: [...profile.plugins, ...pairing.plugins, ...(options.additionalPlugins ?? [])],
    expose: [...workerExposedOperations, ...profile.expose, ...pairing.expose],
    devices,
  })
  return { handler: request => app.handler(request) }
}
