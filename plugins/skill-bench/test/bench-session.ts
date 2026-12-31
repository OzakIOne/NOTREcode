import * as NodeServices from '@effect/platform-node/NodeServices'
import { checkout } from '@notrecode/cli-testing/checkout'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { evalsBuiltin, type EvalsOptions } from '@notrecode/evals/builtin'
import { evalsPlugin } from '@notrecode/evals'
import type { EvalTask } from '@notrecode/evals/contracts'
import { Host } from '@notrecode/host'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { modelsPlugin, scriptedModels } from '@notrecode/models'
import { builtin, distributionBuiltins, local, type Runtime } from '@notrecode/runtime'
import { skillBenchPlugin } from '@notrecode/skill-bench'
import { skillBenchBuiltin } from '@notrecode/skill-bench/builtin'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'

/** The distribution's built-in entries, the runtime's and those its plugin packages carry. */
const builtinPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))

/** The checkout's own `notre`, so each eval run starts the code under test rather than an installed release. */
const { cliMain } = await Effect.runPromise(checkout.pipe(Effect.provide(NodeServices.layer)))

/** A home for the installation, the directory runs make their scratch homes in, and one for skill folders. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-skill-bench-test-' })
  const runs = path.join(root, 'runs')
  yield* fs.makeDirectory(runs, { recursive: true })
  const skill = (version: string, files: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const dir = path.join(root, 'skills', version, 'demo')
      yield* fs.makeDirectory(dir, { recursive: true })
      yield* Effect.forEach(Object.entries(files), ([file, text]) => fs.writeFileString(path.join(dir, file), text), { discard: true })

      return dir
    })

  const project = path.join(root, 'project')
  // A project with settings of its own is one trust has to grant; an empty one is trusted as having nothing to load.
  yield* fs.makeDirectory(path.join(project, '.notrecode'), { recursive: true })
  yield* fs.writeFileString(path.join(project, '.notrecode', 'config.json'), '{}\n')

  return { home: path.join(root, 'home'), project, runs, left: fs.readDirectory(runs), skill }
})

/** One process on `home` with evals and the skill bench on, a priced scripted model answering every model call `turns`. */
export const session = <A, E>(
  options: {
    readonly home: string
    readonly evals: EvalsOptions
    readonly turns: ReadonlyArray<{ readonly text: ReadonlyArray<string> }>
    readonly project?: string
  },
  use: Effect.Effect<A, E, Kernel | Runtime>,
) =>
  Effect.gen(function* () {
    const host = yield* Host
    const evals: EvalsOptions = { cli: { command: host.execPath, args: ['--no-warnings', cliMain] }, ...options.evals }
    const models = builtin({
      id: 'models',
      description: 'Models with a priced scripted provider.',
      enabledByDefault: true,
      config: Schema.Struct({}),
      plugins: () => [
        modelsPlugin(),
        scriptedModels({ turns: options.turns, repeat: true, price: { inputPerMillion: 1_000_000, outputPerMillion: 1_000_000 } }),
      ],
    })
    const entries = [
      ...builtinPlugins.filter(entry => !['evals', 'models', 'skill-bench'].includes(entry.id)),
      models,
      builtin({ ...evalsBuiltin, enabledByDefault: true, load: async () => [evalsPlugin(evals)] }),
      builtin({ ...skillBenchBuiltin, enabledByDefault: true, load: async () => [skillBenchPlugin()] }),
    ]
    const runtime = local({ project: options.project ?? null, pluginLoad: 'off', builtins: () => withConfigBuiltin(entries), plugins: [] })
    const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))
    return yield* use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
  })

export const skillV1 = {
  'SKILL.md':
    '---\nname: demo\ndescription: Use when the user asks for a release note; writes NOTES.md in the house style.\n---\nWrite NOTES.md with a one-line summary.\n',
}
export const skillV2 = {
  'SKILL.md':
    '---\nname: demo\ndescription: Use when the user asks for a release note; writes NOTES.md with a summary and a list of changes.\n---\nWrite NOTES.md: a summary line, then one bullet per change.\n',
}

/** Work the skill should improve: graded by a judge rubric, its transcript writes NOTES.md. */
export const notes: EvalTask = {
  id: 'demo-notes',
  title: 'Writes a release note',
  prompt: 'Write the release note for 1.2.',
  skill: 'demo',
  files: {},
  scorers: [{ type: 'judge', rubric: 'NOTES.md has a summary line.' }],
  threshold: 0.5,
  tokenGuess: { input: 1000, output: 100 },
  script: [{ toolCalls: [{ id: 'c1', name: 'shell_run', params: { command: 'echo "1.2: faster" > NOTES.md' } }] }, { text: ['Written.'] }],
}

/** A trigger case: the request should load the skill; graded only by whether it did, so never judged pairwise. */
export const loads: EvalTask = {
  id: 'demo-loads',
  title: 'Loads demo for a release note',
  prompt: 'Draft the release note.',
  skill: 'demo',
  files: {},
  scorers: [{ type: 'skill-loaded', name: 'demo' }],
  tokenGuess: { input: 1000, output: 100 },
  script: [{ toolCalls: [{ id: 'c1', name: 'skills_get', params: { name: 'demo' } }] }, { text: ['Done.'] }],
}

/** The scripted judge: a rubric score for evals, and a pairwise pick that always names the first answer shown. */
export const judgeTurns = [{ text: ['{"score": 0.7, "winner": "1", "reason": "the first one reads better"}'] }]
export const judge = { model: 'scripted/default', budgetMicros: 1_000_000 }

// Each run starts `notre` about three times on its own scratch home (about 3 s each); a match here is four runs, and
// the evals system test measured up to 3x slower on CI: 480 s keeps a slow box green and still fails a hang.
export const timeout = 480_000
