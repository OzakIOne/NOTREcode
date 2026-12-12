import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { definePlugin, Kernel, type Participant, type Plugin, withInvocation } from '@maocode/kernel'
import { instructionsPlugin } from '@maocode/instructions'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import { envelopesPlugin, reviewsPlugin } from '@maocode/reviews'
import { builtin, builtinPlugins, local, type Runtime, type RuntimeServices } from '@maocode/runtime'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { workspaceJjPlugin, type WorkspaceJjOptions } from '@maocode/workspace-jj'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { SqlClient } from 'effect/sql'
import { backlogGet, backlogWatch, type Item } from '../src/contracts.ts'
import { backlogPlugin, type BacklogPluginOptions } from '../src/plugin.ts'

const NoConfig = Schema.Struct({})

const withSetupServices = <Rest, A>(plugin: Plugin<Rest | A>, services: Layer.Layer<A>): Plugin<Exclude<Rest, A>> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-backlog-' })
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })
  return { root, home: path.join(root, 'home'), workspace }
})

export interface SessionOptions {
  readonly home: string
  readonly workspace: string
  readonly turns?: ReadonlyArray<ScriptedStep>
  readonly backlog?: BacklogPluginOptions
  /** Loads workspace-jj (per-thread JJ workspaces) with these options. */
  readonly workspaces?: WorkspaceJjOptions
}

/** JJ has no identity on a fresh machine: the child processes get one explicitly instead of touching the user's config. */
const jjEnvironment = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }

/**
 * One process lifetime on the local runtime profile: scripted models, tools-core, the agent loop, reviews (every gate
 * off, as by default) and the backlog plugin configured by the test.
 */
export const session = <A, E>(options: SessionOptions, use: Effect.Effect<A, E, Kernel | Runtime>) => {
  const tools = withSetupServices(toolsCorePlugin(), Layer.mergeAll(NodeServices.layer, Workspace.layer(options.workspace), ShellJobs.layer))
  const entry = (id: string, plugins: () => ReadonlyArray<Plugin<RuntimeServices>>) =>
    builtin({ id, description: id, enabledByDefault: true, config: NoConfig, plugins: () => plugins() })
  const extra = [
    entry('models', () => [modelsPlugin(), scriptedModels({ turns: options.turns ?? [] })]),
    entry('tools', () => [tools]),
    entry('instructions', () => [instructionsPlugin({ globalRoots: [], home: options.home })]),
    entry('agent-loop', () => [agentLoopPlugin({ defaultModel: 'scripted/default' })]),
    entry('reviews', () => [reviewsPlugin({}), envelopesPlugin]),
    ...(options.workspaces === undefined
      ? []
      : [
          entry('workspace', () => [
            withSetupServices<SqlClient.SqlClient, NodeServices.NodeServices>(
              workspaceJjPlugin({ environment: jjEnvironment, ...options.workspaces }),
              NodeServices.layer,
            ),
          ]),
        ]),
  ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins.filter(each => each.id !== 'reviews' && each.id !== 'backlog'),
      ...extra,
      builtin({ id: 'backlog', description: 'backlog', enabledByDefault: true, config: NoConfig, plugins: () => [backlogPlugin(options.backlog ?? {})] }),
    ],
    plugins: [],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))
  return use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
}

export const as = (principal: Participant) => withInvocation({ participant: principal, scope: {}, correlationId: `test-${principal.id}` })

/**
 * Resolves with the item once `ready(item)` holds. Race-free without polling: the watch says `Subscribed` before the
 * first read, so a change between the read and the subscription is still seen.
 */
export const untilItem = (id: string, ready: (item: Item) => boolean) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return yield* kernel.stream(backlogWatch, {}).pipe(
      Stream.filter(change => change._tag === 'Subscribed' || change.id === id),
      Stream.mapEffect(() => Effect.map(kernel.invoke(backlogGet, { id }), detail => detail.item)),
      Stream.filter(ready),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
    )
  })

/** Runs `jj` in a directory for test setup only (workspace-jj has its own adapter). */
const jj = (args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make('jj', [...args], { cwd, env: jjEnvironment, extendEnv: true, stdin: 'ignore' }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        if (exitCode !== 0) return yield* Effect.die(new Error(`jj ${args.join(' ')} failed in ${cwd}: ${stderr}`))
        return stdout
      }),
    )
  })

/** A JJ project with a `main` bookmark and an empty working-copy change on top, under `root`. */
export const initRepo = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const project = path.join(root, 'project')
    yield* fs.makeDirectory(project, { recursive: true })
    yield* jj(['git', 'init'], project)
    yield* fs.writeFileString(path.join(project, 'README.md'), 'base\n')
    yield* fs.writeFileString(path.join(project, 'AGENTS.md'), 'Project rules.\n')
    yield* jj(['describe', '-m', 'base'], project)
    yield* jj(['bookmark', 'create', 'main', '-r', '@'], project)
    yield* jj(['new'], project)
    return project
  })

/** Fails unless `file` is tracked at the project's `main` bookmark. */
/** The description of the revision `main` points at. */
export const mainDescription = (project: string) => Effect.map(jj(['log', '--no-graph', '-r', 'main', '-T', 'description'], project), text => text.trim())

export const assertOnMain = (project: string, file: string) =>
  Effect.gen(function* () {
    const files = (yield* jj(['file', 'list', '-r', 'main'], project)).split('\n').map(line => line.trim())
    if (!files.includes(file)) return yield* Effect.die(new Error(`${file} is not on main: ${files.join(', ')}`))
  })
