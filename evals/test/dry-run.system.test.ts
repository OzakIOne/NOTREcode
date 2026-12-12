import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { modelsPlugin } from '@maocode/models'
import { modelsList } from '@maocode/models/contracts'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Schema } from 'effect'
import { type EvalOptions, EvalReport, providerFor, runEval } from '../src/runner.ts'
import { tasks } from '../src/tasks.ts'

/** 16 runs on fresh runtimes (SQLite files), 8 sandbox processes and two `node` test runs: a few seconds locally. */
const suiteTimeout = 90_000

const NoConfig = Schema.Struct({})

/**
 * The models plugin wired to the provider `runEval` builds, on a fresh installation home: what `models.list` answers is
 * what a real run prices its tokens with. Reads catalogs only, so no key and no network.
 */
const listedThrough = (options: EvalOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-eval-models-' })
    const runtime = local({
      project: null,
      pluginLoad: 'off',
      builtins: [
        ...builtinPlugins.filter(each => each.id !== 'models'),
        builtin({ id: 'models', description: 'models', enabledByDefault: true, config: NoConfig, plugins: () => [modelsPlugin(), providerFor(options)] }),
      ],
    })
    const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
    return yield* Effect.gen(function* () {
      const kernel = yield* Kernel
      return yield* kernel.invoke(modelsList, { provider: 'deepseek' })
    }).pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
  }).pipe(Effect.scoped)

describe('eval runner', () => {
  it.live(
    'a dry run passes every task in both modes and writes the JSON results and the markdown summary',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const outDir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-eval-results-' })
        const outcome = yield* runEval({
          // The default `--model` of `src/main.ts`; that module runs the CLI on import, so the id is spelled here.
          model: 'deepseek/deepseek-flash',
          dry: true,
          modes: ['tools', 'codemode'],
          outDir,
          keyEnv: 'DEEPSEEK_API_KEY',
          maxSteps: 10,
          timeoutMs: 60_000,
        })
        const failures = outcome.report.results.filter(result => !result.success).map(result => `${result.task}/${result.mode}: ${result.detail}`)
        assert.deepStrictEqual(failures, [])
        assert.strictEqual(outcome.report.results.length, tasks.length * 2)
        assert.isAtLeast(tasks.length, 8)

        for (const task of tasks) {
          const tools = outcome.report.results.find(result => result.task === task.id && result.mode === 'tools')
          const codemode = outcome.report.results.find(result => result.task === task.id && result.mode === 'codemode')
          assert.strictEqual(codemode?.modelCalls, 2, `${task.id}: one program, then the answer`)
          assert.strictEqual(codemode?.modelToolCalls, 1)
          assert.isAbove(tools?.modelToolCalls ?? 0, 1, `${task.id}: the tools script calls tools one by one`)
          assert.isAbove(codemode?.operationCalls ?? 0, 0, `${task.id}: the program's calls are counted`)
          assert.isAbove(tools?.inputTokens ?? 0, 0)
          assert.isFalse(tools?.measured, 'dry-run tokens are estimates')
        }

        const written = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(EvalReport))(yield* fs.readFileString(outcome.json))
        assert.strictEqual(written.results.length, outcome.report.results.length)
        const summary = yield* fs.readFileString(outcome.markdown)
        assert.include(summary, '| mode | success |')
        assert.include(summary, '| codemode | 8/8 |')
        assert.include(summary, '| tools | 8/8 |')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    suiteTimeout,
  )

  it.live(
    'a real model is priced from its provider catalog, and --price overrides it',
    () =>
      Effect.gen(function* () {
        const base: EvalOptions = {
          model: 'deepseek/deepseek-flash',
          dry: false,
          modes: ['tools'],
          outDir: '/unused',
          keyEnv: 'DEEPSEEK_API_KEY',
          maxSteps: 1,
          timeoutMs: 1_000,
        }
        // No `--price`: the provider's own catalog prices deepseek-flash (DeepSeek's published peak rates).
        const catalog = yield* listedThrough(base)
        assert.deepStrictEqual(new Map(catalog.map(model => [model.id, model])).get('deepseek/deepseek-flash')?.price, {
          inputPerMillion: 300_000,
          outputPerMillion: 1_200_000,
          cachedInputPerMillion: 6_000,
        })
        const priced = yield* listedThrough({ ...base, price: { input: 1, output: 2, cachedInput: 0.5 } })
        assert.deepStrictEqual(new Map(priced.map(model => [model.id, model])).get('deepseek/deepseek-flash')?.price, {
          inputPerMillion: 1_000_000,
          outputPerMillion: 2_000_000,
          cachedInputPerMillion: 500_000,
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    suiteTimeout,
  )

  it.live(
    '--repeat runs each task and mode N times, and the summary reports the mean and the spread',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const outDir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-eval-results-' })
        const outcome = yield* runEval({
          model: 'deepseek/deepseek-flash',
          dry: true,
          modes: ['tools', 'codemode'],
          tasks: ['largest-module'],
          repeat: 2,
          outDir,
          keyEnv: 'DEEPSEEK_API_KEY',
          maxSteps: 10,
          timeoutMs: 60_000,
        })
        assert.strictEqual(outcome.report.results.length, 2 * 2)
        for (const mode of ['tools', 'codemode'])
          assert.deepStrictEqual(
            outcome.report.results.filter(result => result.mode === mode).map(result => result.attempt),
            [1, 2],
            mode,
          )
        assert.deepStrictEqual(outcome.report.warnings, [])
        assert.match(outcome.summary, /\| tools \| 2\/2 \| [\d,]+ \([\d,]+–[\d,]+\) \|/)
        assert.match(outcome.summary, /\| largest-module \| tools \| 2 \|/)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    suiteTimeout,
  )
})
