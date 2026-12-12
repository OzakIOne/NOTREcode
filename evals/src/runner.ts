/* oxlint-disable antislop/no-export-bag -- one eval seam: `main.ts` builds the provider and prints the price warnings before the run, the system test builds the same provider from the same options, and both also call `runEval`; the package has one source directory, and a second module would only split one wiring. */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin, agentRun } from '@maocode/agent-loop'
import { codemodePlugin, codemodeToolModePlugin, type ToolMode } from '@maocode/codemode'
import { contribute, contributeEach, definePlugin, Kernel, type Plugin } from '@maocode/kernel'
import {
  anthropicProvider,
  deepseekProvider,
  envSecrets,
  ModelsConfig,
  modelsPlugin,
  openAiCompatibleProvider,
  openAiProvider,
  openRouterProvider,
  type Price,
  scriptedModels,
  type ScriptedStep,
  type Secrets,
} from '@maocode/models'
import { type ModelRequest, modelNameOf, modelsInvoke, providerOf } from '@maocode/models/contracts'
import { builtin, builtinPlugins, local, type RuntimeServices } from '@maocode/runtime'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Clock, ConfigProvider, DateTime, Duration, Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import { FetchHttpClient } from 'effect/http'
import type { HttpClient } from 'effect/http/HttpClient'
import type { ChildProcessSpawner } from 'effect/process'
import { type EvalTask, prepareWorkspace, tasks as allTasks } from './tasks.ts'

export const evalModes = ['tools', 'codemode'] as const satisfies ReadonlyArray<ToolMode>
export type EvalMode = (typeof evalModes)[number]

export interface EvalOptions {
  /** `provider/model`. Ignored by a dry run, which uses the scripted provider. */
  readonly model: string
  readonly dry: boolean
  readonly modes: ReadonlyArray<EvalMode>
  /** Task ids; all tasks when omitted. */
  readonly tasks?: ReadonlyArray<string>
  /** Where the JSON results and the markdown summary go. */
  readonly outDir: string
  /** Environment variable holding the API key, read as `secret:<keyEnv>`. */
  readonly keyEnv: string
  /** Base URL of an OpenAI-compatible server for a provider maocode does not know. */
  readonly baseUrl?: string
  /** Price per million tokens, for cost when the provider's catalog has none. */
  readonly price?: { readonly input: number; readonly output: number; readonly cachedInput: number }
  /** Attempts per task and mode, for the model's own variance. Default 1. */
  readonly repeat?: number
  readonly maxSteps: number
  readonly timeoutMs: number
}

const EvalResult = Schema.Struct({
  task: Schema.String,
  category: Schema.String,
  mode: Schema.Literals(evalModes),
  /** Which attempt this is for the task and mode, 1-based (`--repeat`). */
  attempt: Schema.Int,
  model: Schema.String,
  success: Schema.Boolean,
  detail: Schema.String,
  /** The agent run's final state: `completed`, `failed`, `waitingApproval`, or `timeout`. */
  state: Schema.String,
  modelCalls: Schema.Int,
  inputTokens: Schema.Int,
  cachedTokens: Schema.Int,
  outputTokens: Schema.Int,
  /** Micro-dollars from the provider catalog price (or `--price`). */
  costMicros: Schema.Int,
  /** False when a provider (or the dry run) reported no usage and the tokens are estimates. */
  measured: Schema.Boolean,
  wallMs: Schema.Int,
  /** Tool calls the model made (a `code_run` counts once). */
  modelToolCalls: Schema.Int,
  /** Workspace operations that actually ran, whether called directly or from a program. */
  operationCalls: Schema.Int,
})
type EvalResult = typeof EvalResult.Type

export const EvalReport = Schema.Struct({
  startedAt: Schema.String,
  model: Schema.String,
  dry: Schema.Boolean,
  /** What the run cannot price, said before it starts: empty when the provider catalog prices the model. */
  warnings: Schema.Array(Schema.String),
  results: Schema.Array(EvalResult),
})
export type EvalReport = typeof EvalReport.Type

const agentTools = ['fs.read', 'fs.write', 'fs.edit', 'fs.glob', 'fs.grep', 'shell.run', 'code.run']
const workspaceOperations = new Set(agentTools.filter(id => id !== 'code.run'))
const dryModel = 'scripted/dry-run'

const NoConfig = Schema.Struct({})

/** Dollars per million tokens → the catalog's micro-dollars per million. */
const dollarsPerMillion = (input: number, output: number, cachedInput: number): Price => ({
  inputPerMillion: Math.round(input * 1_000_000),
  outputPerMillion: Math.round(output * 1_000_000),
  cachedInputPerMillion: Math.round(cachedInput * 1_000_000),
})

class UnknownTask extends Schema.TaggedError<UnknownTask>()('UnknownTask', { tasks: Schema.Array(Schema.String), hint: Schema.String }) {}

/** The dry run is costed at DeepSeek chat prices so the two modes compare in dollars too. */
const dryPrice = dollarsPerMillion(0.28, 0.42, 0.028)

const withSetupServices = <Rest, A>(plugin: Plugin<Rest | A>, services: Layer.Layer<A>): Plugin<Rest> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

interface Meter {
  modelCalls: number
  inputTokens: number
  cachedTokens: number
  outputTokens: number
  costMicros: number
  measured: boolean
  modelToolCalls: number
  operationCalls: number
}

/** Counts model usage and workspace operations for one task run, from the kernel's own observe phase. */
const meterPlugin = (meter: Meter) =>
  definePlugin({
    id: 'eval-meter',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(modelsInvoke).observe({
        name: 'usage',
        tap: event =>
          Effect.sync(() => {
            if (event._tag !== 'Element') return
            const part = event.output
            if (part._tag === 'ToolCall') meter.modelToolCalls++
            if (part._tag !== 'Finish') return
            meter.modelCalls++
            meter.inputTokens += part.usage.inputTokens
            meter.cachedTokens += part.usage.cachedTokens
            meter.outputTokens += part.usage.outputTokens
            meter.costMicros += part.costMicros ?? 0
            meter.measured &&= part.measured
          }),
      }),
      contributeEach({
        select: operation => workspaceOperations.has(operation.id),
        build: operation => ({
          phase: 'observe',
          name: `count:${operation.id}`,
          tap: (event: { readonly _tag: string }) =>
            Effect.sync(() => {
              if (event._tag === 'Started') meter.operationCalls++
            }),
        }),
      }),
    ]),
  })

/** A scripted turn whose usage is estimated from what was sent and answered (4 characters per token), like an unmetered provider. */
const dryStep =
  (turn: EvalTask['dry']['tools'][number]): ScriptedStep =>
  (request: ModelRequest) => {
    const answer = turn.toolCalls === undefined ? { text: [turn.text ?? ''] } : { toolCalls: turn.toolCalls }
    const usage = { inputTokens: Math.ceil(JSON.stringify(request).length / 4), outputTokens: Math.ceil(JSON.stringify(answer).length / 4) }
    return { ...answer, usage }
  }

/** The providers whose own catalog prices the models they serve: `--price` is only needed past them. */
const providerPrefixes: ReadonlySet<string> = new Set(['deepseek', 'openrouter', 'openai', 'anthropic'])

/**
 * The provider `runEval` calls the model through. Without `--price` a provider maocode knows keeps its own catalog, so
 * the model it prices is costed; only an OpenAI-compatible server (`--base-url`, or a prefix no provider serves) needs a
 * one-entry catalog, and it carries the price when one is given.
 */
export const providerFor = (options: EvalOptions): Plugin<never> => {
  const prefix = providerOf(options.model)
  const price: Price | undefined =
    options.price === undefined ? undefined : dollarsPerMillion(options.price.input, options.price.output, options.price.cachedInput)
  const catalog = price === undefined ? undefined : [{ name: modelNameOf(options.model), price }]
  const provider = (() => {
    if (options.baseUrl !== undefined)
      return openAiCompatibleProvider({ id: prefix, baseUrl: options.baseUrl, catalog: catalog ?? [{ name: modelNameOf(options.model) }] })
    switch (prefix) {
      case 'deepseek':
        return deepseekProvider(catalog === undefined ? {} : { catalog })
      case 'openrouter':
        return openRouterProvider(catalog === undefined ? {} : { catalog })
      case 'openai':
        return openAiProvider(catalog === undefined ? {} : { catalog })
      case 'anthropic':
        return anthropicProvider(catalog === undefined ? {} : { catalog })
      default:
        return openAiCompatibleProvider({ id: prefix, baseUrl: 'http://127.0.0.1:11434/v1', catalog: catalog ?? [{ name: modelNameOf(options.model) }] })
    }
  })()
  const settings = { accounts: [{ id: 'eval', provider: prefix, apiKey: `secret:${options.keyEnv}` }] }
  return withSetupServices<never, HttpClient | ModelsConfig | Secrets>(
    provider,
    Layer.mergeAll(Layer.succeed(ModelsConfig, settings), envSecrets, FetchHttpClient.layer),
  )
}

/**
 * What the cost column cannot show, decided before the first task so the message precedes the run (no kernel exists
 * yet). A dry run is costed at the scripted price, so it never warns.
 */
export const priceWarnings = (options: EvalOptions): ReadonlyArray<string> => {
  if (options.dry || options.price !== undefined) return []
  const prefix = providerOf(options.model)
  if (options.baseUrl === undefined && providerPrefixes.has(prefix)) return []
  return [`No price for ${options.model}: the cost column reads 0. Pass --price in,out[,cached] in dollars per million tokens.`]
}

/** Runs one task in one mode on a fresh installation home and workspace. */
const runOne = (task: EvalTask, mode: EvalMode, attempt: number, options: EvalOptions) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: `maocode-eval-${task.id}-` })
      const home = path.join(root, 'home')
      const workspaceRoot = path.join(root, 'workspace')
      yield* fs.makeDirectory(workspaceRoot, { recursive: true })
      const workspace = yield* prepareWorkspace(task, workspaceRoot)
      const model = options.dry ? dryModel : options.model
      const meter: Meter = {
        modelCalls: 0,
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        costMicros: 0,
        measured: true,
        modelToolCalls: 0,
        operationCalls: 0,
      }
      const models = options.dry
        ? [modelsPlugin(), scriptedModels({ provider: 'scripted', models: ['dry-run'], price: dryPrice, turns: task.dry[mode].map(dryStep) })]
        : [withSetupServices(modelsPlugin(), Layer.succeed(ModelsConfig, {})), providerFor(options)]
      const tools = withSetupServices<RuntimeServices, Workspace | ShellJobs | ChildProcessSpawner.ChildProcessSpawner>(
        toolsCorePlugin(),
        Layer.mergeAll(NodeServices.layer, Workspace.layer(workspaceRoot), ShellJobs.layer),
      )
      const codemodeSettings = { agents: { eval: mode } }
      const codemode = withSetupServices<RuntimeServices, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>(
        codemodePlugin(codemodeSettings),
        NodeServices.layer,
      )
      const entry = (id: string, plugins: ReadonlyArray<Plugin<RuntimeServices>>) =>
        builtin({ id, description: id, enabledByDefault: true, config: NoConfig, plugins: () => plugins })
      const runtime = local({
        project: null,
        pluginLoad: 'off',
        builtins: [
          ...builtinPlugins,
          entry('models', models),
          entry('tools', [tools]),
          entry('agent-loop', [agentLoopPlugin({ agents: [{ id: 'eval', model, tools: agentTools, maxSteps: options.maxSteps }] })]),
          entry('codemode', [codemode, codemodeToolModePlugin(codemodeSettings)]),
          entry('eval-meter', [meterPlugin(meter)]),
        ],
      })
      const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
      const started = yield* Clock.currentTimeMillis
      const state = yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: task.id })
        yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: task.prompt }] })
        const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'eval', wait: true })
        return run.state
      }).pipe(
        Effect.provide(runtime.pipe(Layer.provide(environment))),
        Effect.timeoutOption(Duration.millis(options.timeoutMs)),
        Effect.map(Option.getOrElse(() => 'timeout')),
        Effect.catchCause(cause => Effect.succeed(`error: ${String(cause).split('\n')[0] ?? 'unknown'}`)),
      )
      const wallMs = (yield* Clock.currentTimeMillis) - started
      const check = yield* task.check(workspace)
      const result: EvalResult = {
        task: task.id,
        category: task.category,
        mode,
        attempt,
        model,
        success: state === 'completed' && check.ok,
        detail: state === 'completed' ? check.detail : `${state}; ${check.detail}`,
        state,
        modelCalls: meter.modelCalls,
        inputTokens: meter.inputTokens,
        cachedTokens: meter.cachedTokens,
        outputTokens: meter.outputTokens,
        costMicros: meter.costMicros,
        measured: meter.measured && !options.dry,
        wallMs,
        modelToolCalls: meter.modelToolCalls,
        operationCalls: meter.operationCalls,
      }
      return result
    }),
  ).pipe(Effect.withSpan('eval task run', { attributes: { task: task.id, mode, attempt } }))

const average = (values: ReadonlyArray<number>) => (values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length)
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`
const round = (value: number) => Math.round(value).toLocaleString('en-US')
/** One cell: the mean, or `mean (min–max)` when a task ran more than once (a spread of one is noise). */
const cell = (values: ReadonlyArray<number>, repeated: boolean) =>
  repeated ? `${round(average(values))} (${round(Math.min(...values))}–${round(Math.max(...values))})` : round(average(values))

/** The markdown summary: totals per mode, then every task side by side. */
const summarize = (report: EvalReport) => {
  const modes = evalModes.filter(mode => report.results.some(result => result.mode === mode))
  const perMode = modes.map(mode => {
    const results = report.results.filter(result => result.mode === mode)
    const repeated = new Set(results.map(result => result.task)).size < results.length
    const spread = (pick: (result: EvalResult) => number) => cell(results.map(pick), repeated)
    const mean = (pick: (result: EvalResult) => number) => average(results.map(pick)).toFixed(1)
    const cost = dollars(results.reduce((total, result) => total + result.costMicros, 0))
    return `| ${mode} | ${results.filter(result => result.success).length}/${results.length} | ${spread(result => result.inputTokens)} | ${spread(result => result.outputTokens)} | ${cost} | ${spread(result => result.wallMs)} | ${mean(result => result.modelCalls)} | ${mean(result => result.modelToolCalls)} | ${mean(result => result.operationCalls)} |`
  })
  const perTask = report.results.map(
    result =>
      `| ${result.task} | ${result.mode} | ${result.attempt} | ${result.success ? 'pass' : 'FAIL'} | ${round(result.inputTokens)} | ${round(result.outputTokens)} | ${dollars(result.costMicros)} | ${round(result.wallMs)} | ${result.modelCalls} | ${result.modelToolCalls} | ${result.operationCalls} | ${result.detail.replaceAll('|', '/')} |`,
  )
  return [
    `# Eval: ${report.model}${report.dry ? ' (dry run)' : ''}`,
    '',
    `Started ${report.startedAt}. ${report.dry ? 'Dry run: scripted model, tokens estimated at 4 characters per token, costed at DeepSeek chat prices; it checks the pipeline, not a model.' : 'Tokens and cost as reported by the provider.'}`,
    ...report.warnings.map(warning => `> ${warning}`),
    '',
    '| mode | success | avg input tokens | avg output tokens | total cost | avg wall ms | avg model calls | avg tool calls | avg operations |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...perMode,
    '',
    '| task | mode | attempt | result | input tokens | output tokens | cost | wall ms | model calls | tool calls | operations | detail |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...perTask,
    '',
  ].join('\n')
}

const encodeReport = Schema.encodeEffect(Schema.fromJsonString(EvalReport))

/**
 * Runs every selected task, in every mode, `repeat` times each, sequentially (one model account, comparable wall
 * times), then writes `<outDir>/<stamp>-<model>.json` and the markdown summary next to it.
 */
export const runEval = (options: EvalOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const selected = options.tasks === undefined ? allTasks : allTasks.filter(task => options.tasks?.includes(task.id) === true)
    const unknown = (options.tasks ?? []).filter(id => !allTasks.some(task => task.id === id))
    if (unknown.length > 0) return yield* new UnknownTask({ tasks: unknown, hint: `Pick from ${allTasks.map(task => task.id).join(', ')} (--tasks a,b).` })
    const now = yield* DateTime.now
    const startedAt = DateTime.formatIso(now)
    const attempts = Array.from({ length: options.repeat ?? 1 }, (_each, index) => index + 1)
    const runs = selected.flatMap(task => options.modes.flatMap(mode => attempts.map(attempt => ({ task, mode, attempt }))))
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- runs share one model account; sequential runs keep wall times comparable
    const results = yield* Effect.forEach(runs, run => runOne(run.task, run.mode, run.attempt, options))
    const report: EvalReport = { startedAt, model: options.dry ? dryModel : options.model, dry: options.dry, warnings: priceWarnings(options), results }
    const stamp = startedAt.replaceAll(/[:.]/gu, '-')
    const name = `${stamp}-${report.model.replaceAll(/[^A-Za-z0-9.-]+/gu, '_')}${options.dry ? '-dry' : ''}`
    yield* fs.makeDirectory(options.outDir, { recursive: true })
    const json = path.join(options.outDir, `${name}.json`)
    const markdown = path.join(options.outDir, `${name}.md`)
    yield* fs.writeFileString(json, `${yield* encodeReport(report)}\n`)
    const summary = summarize(report)
    yield* fs.writeFileString(markdown, summary)
    return { report, json, markdown, summary }
  })
