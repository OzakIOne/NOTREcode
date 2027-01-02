import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { builtin, local, OnboardingEvaluation, type OnboardingStep } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { aiAccountsBuiltin } from '../src/builtin.ts'

/**
 * Setup's first account step brings the accounts over from DSH (plans/work/marketplace-plan.md D10; Raycast's "import
 * from the tool you used before"): before anything is imported the step is open, its action imports through
 * `accounts.importFrom`, and afterwards it is done. The step is read off the declared entry and judged by the same
 * `OnboardingEvaluation` the manager uses.
 */
const invokeJson = (id: string, input: Schema.Json = {}) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel

    return Schema.decodeUnknownSync(Schema.Json)(yield* kernel.invokeEncoded(id, input))
  })

/** The entry the plugin declares, turned on as `notre setup` turns it on. */
const builtins = () => [{ ...builtin(aiAccountsBuiltin), enabledByDefault: true }]

const installation = (env: Readonly<Record<string, string>>) =>
  local({ project: null, pluginLoad: 'off', builtins: () => builtins() }).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env })))),
  )

const steps = (): ReadonlyArray<OnboardingStep> => builtins().find(entry => entry.id === 'ai-accounts')?.manifest?.onboarding ?? []

describe('the import-dsh onboarding step', () => {
  it('comes first among the account steps', () => {
    assert.deepStrictEqual(
      steps()
        .slice(0, 2)
        .map(step => step.id),
      ['import-dsh', 'adopt-logins'],
    )
  })

  it.live(
    'is open while DSH holds an account notrecode has not imported, and done once its action ran',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-import-dsh-step-' }))
          const home = path.join(root, 'home')
          const claude = path.join(root, 'claude-work')
          const dsh = path.join(root, 'dsh')
          yield* fs.makeDirectory(claude, { recursive: true })
          yield* fs.makeDirectory(path.join(dsh, 'plugins', 'ai-accounts'), { recursive: true })
          yield* fs.writeFileString(
            path.join(dsh, 'plugins', 'ai-accounts', 'accounts.json'),
            JSON.stringify({ accounts: [{ instanceId: 'claude_work', kind: 'claude', displayName: 'Claude work', enabled: true, homePath: claude }] }),
          )
          const env = {
            NOTRECODE_HOME: path.join(root, 'notrecode'),
            HOME: home,
            DSH_HOME: dsh,
            CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
            CODEX_HOME: path.join(home, '.codex'),
            COPILOT_HOME: path.join(home, '.copilot'),
            VIBE_HOME: path.join(home, '.vibe'),
            XDG_DATA_HOME: path.join(home, '.local', 'share'),
          }
          const step = steps().find(each => each.id === 'import-dsh')
          assert.isDefined(step)
          if (step === undefined) return
          assert.isTrue(step.optional, 'a machine without DSH skips it')
          yield* Effect.gen(function* () {
            const before = yield* invokeJson(step.check.operation, step.check.input ?? {})
            assert.isFalse(OnboardingEvaluation.isDone(step, before), 'an account DSH holds and notrecode does not is a step to do')
            yield* invokeJson(step.action?.operation ?? '', step.action?.input ?? {})
            const after = yield* invokeJson(step.check.operation, step.check.input ?? {})
            assert.isTrue(OnboardingEvaluation.isDone(step, after), 'once imported, the step is done')
          }).pipe(Effect.provide(installation(env)))
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    // A boot of the runtime (SQLite, the built-ins) on a scratch home: seconds, not milliseconds.
    30_000,
  )

  // Every setup and doctor run asks the check: on a machine without DSH a failing preview would record friction each time.
  it.live(
    'on a machine without DSH the check answers nothing to import, so the step reads done and nothing fails',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-import-dsh-none-' }))
          const home = path.join(root, 'home')
          yield* fs.makeDirectory(home, { recursive: true })
          const step = steps().find(each => each.id === 'import-dsh')
          assert.isDefined(step)
          if (step === undefined) return
          const answer = yield* invokeJson(step.check.operation, step.check.input ?? {}).pipe(
            Effect.provide(installation({ NOTRECODE_HOME: path.join(root, 'notrecode'), HOME: home })),
          )
          assert.isTrue(OnboardingEvaluation.isDone(step, answer), 'nothing to bring over is a step already done')
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    30_000,
  )
})
