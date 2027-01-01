import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin, agentRun } from '@notrecode/agent-loop'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { builtin, local, type RuntimeServices } from '@notrecode/runtime'
import { RunStates, runsWatch } from '@notrecode/runs/contracts'
import { messagesSend, threadsCreate, threadsGet } from '@notrecode/threads/contracts'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { triggersPlugin } from '@notrecode/triggers'
import { workspacePlugin } from '@notrecode/workspace'
import { makeJj } from '@notrecode/workspace/jj'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Ref, Schema, type Scope, Stream } from 'effect'
import { agentDelegate } from '../src/contracts.ts'
import { delegationPlugin } from '../src/plugin.ts'

const NoConfig = Schema.Struct({})

const turns: ReadonlyArray<ScriptedStep> = Array.from({ length: 20 }, () => (_request: ModelRequest) => ({ text: ['done'] }))

const jjEnvironment = { JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local', JJ_CONFIG: '/dev/null' }

/** A jj project with a `main` bookmark, beside the `<root>-threads` folder its workspaces go to. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-isolated-batch-' })
  yield* Effect.addFinalizer(() => fs.remove(`${root}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
  const jj = yield* makeJj({ environment: jjEnvironment })
  yield* jj.text(['git', 'init'], { cwd: root })
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj.text(['describe', '-m', 'base'], { cwd: root })
  yield* jj.text(['bookmark', 'create', 'main', '-r', '@'], { cwd: root })
  yield* jj.text(['new'], { cwd: root })

  return root
})

/** Records every child thread the batch created, so a test can ask what became of it. */
const childThreads = (children: Ref.Ref<ReadonlyArray<string>>) =>
  definePlugin({
    id: 'fixture-child-threads',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(threadsCreate).observe({
        name: 'children',
        tap: event =>
          event._tag === 'Succeeded' && event.input.title !== 'parent' ? Ref.update(children, threads => [...threads, event.output.id]) : Effect.void,
      }),
    ]),
  })

/** Scripted models and one native agent, so a turn costs nothing. */
const scriptedAgent = [
  builtin({
    id: 'models',
    description: 'Scripted models.',
    enabledByDefault: true,
    config: NoConfig,
    plugins: () => [modelsPlugin(), scriptedModels({ turns })],
  }),
  builtin({
    id: 'agent-loop',
    description: 'Native agent loop.',
    enabledByDefault: true,
    config: NoConfig,
    plugins: () => [
      agentLoopPlugin({
        defaultModel: 'scripted/default',
        defaultAgent: 'worker',
        agents: [{ id: 'worker', model: 'scripted/default', systemPrompt: 'WORKER: do the task and answer briefly.', tools: [] }],
      }),
    ],
  }),
]

const session = <A, E>(input: { readonly home: string; readonly children: Ref.Ref<ReadonlyArray<string>> }, use: Effect.Effect<A, E, Kernel | Scope.Scope>) => {
  const entry = (id: string, plugin: Plugin<RuntimeServices>) =>
    builtin({ id, description: id, enabledByDefault: true, config: NoConfig, plugins: () => [plugin] })
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: distribution => [
      ...distribution,
      ...scriptedAgent,
      entry('triggers', triggersPlugin({ reconcileInterval: '50 millis', restartDelay: '50 millis' })),
      entry('delegation', delegationPlugin({ stagger: { enabled: false } })),
      entry('workspace', workspacePlugin({ environment: jjEnvironment, trailerDirectory: `${input.home}/shell-trailers` })),
    ],
    plugins: [childThreads(input.children)],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env, NOTRECODE_HOME: input.home } })))
  return use.pipe(Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

const alice = human('alice', { correlationId: 'test' })

/** The whole installation with its real workspace plugin and settings, where every new thread gets a folder of its own. */
const automatic = <A, E>(input: { readonly home: string; readonly minFreeGb?: number }, use: Effect.Effect<A, E, Kernel | Scope.Scope>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const jjConfig = path.join(input.home, 'jj.toml')
    yield* fs.writeFileString(jjConfig, '[user]\nname = "Notrecode Test"\nemail = "test@notrecode.local"\n')
    yield* fs.writeFileString(
      path.join(input.home, 'config.json'),
      `${JSON.stringify({ plugins: { builtin: { workspace: { config: { autoWorkspace: true, minFreeGb: input.minFreeGb ?? 0 } }, delegation: { config: { stagger: { enabled: false } } } } } })}\n`,
    )
    const runtime = local({ project: null, pluginLoad: 'off', builtins: distribution => withConfigBuiltin([...distribution, ...scriptedAgent]) })
    const environment = Layer.mergeAll(
      NodeServices.layer,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env, JJ_CONFIG: jjConfig, NOTRECODE_HOME: input.home } })),
    )

    return yield* use.pipe(Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
  })

const folderOf = (thread: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(workspaceRoot, {})).pipe(
    Effect.map(found => found.root),
    withInvocation({ ...alice, scope: { thread } }),
  )

const ownWorkspace = (thread: string) => Effect.flatMap(Effect.service(Kernel), kernel => Effect.option(kernel.invokeEncoded('workspaces.get', { thread })))

describe('a delegated batch in the shared workspace', () => {
  it.live(
    'each child works in its coordinator’s folder and gets none of its own, also where every thread gets one',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-shared-batch-home-' })
        const root = yield* project
        yield* automatic(
          { home },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* kernel.invoke(threadsCreate, { title: 'parent', project: root })
            yield* kernel.invoke(messagesSend, { thread: parent.id, parts: [{ _tag: 'Text', text: 'Split the fruit count.' }] })
            yield* kernel.invoke(agentRun, { threadId: parent.id, wait: true })
            const folder = yield* folderOf(parent.id)
            assert.notStrictEqual(folder, root, 'the coordinator has a folder of its own')

            const delegated = yield* kernel.invoke(agentDelegate, {
              threadId: parent.id,
              workspace: 'shared',
              tasks: [{ task: 'Task: apples', title: 'apples' }],
            })
            const child = delegated.children[0]!
            yield* kernel.stream(runsWatch, { runId: child.runId }).pipe(
              Stream.filter(entry => entry.event._tag === 'Lifecycle' && RunStates.isTerminal(entry.event.state)),
              Stream.runHead,
            )
            assert.strictEqual(yield* folderOf(child.threadId), folder, 'the child works in the coordinator’s folder')
            assert.isTrue(Option.isNone(yield* ownWorkspace(child.threadId)), 'and none was made for it')

            const nested = yield* kernel.invoke(agentDelegate, { threadId: child.threadId, tasks: [{ task: 'Task: pears', title: 'pears' }] })
            assert.strictEqual(yield* folderOf(nested.children[0]!.threadId), folder, 'so does a child of that child, with nothing said')

            yield* kernel.invokeEncoded('workspaces.create', { thread: child.threadId, project: root })
            assert.notInclude([folder, root], yield* folderOf(child.threadId), 'a folder made for it later is the one it works in')
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )
})

describe('a turn whose own workspace cannot be made', () => {
  /** The first turn is refused; the command its hint names is run as written, and the next turn starts. */
  const refusedThenTurnedOff = (input: { readonly home: string; readonly minFreeGb?: number }, root: string, cause: string) =>
    automatic(
      input,
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'parent', project: root })
        yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Count the fruit.' }] })
        const refused = JSON.stringify(yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true }).pipe(Effect.flip))
        assert.include(refused, cause)
        const [, key = '', value = '', named = ''] = /`notre config set (\S+) (\S+) --thread ([^\s`]+)`/.exec(refused) ?? []
        assert.strictEqual(named, thread.id, refused)

        yield* kernel.invokeEncoded('config.set', { key, value: JSON.parse(value), thread: named })
        const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
        assert.strictEqual(run.state, 'completed')
        assert.isTrue(Option.isNone(yield* ownWorkspace(thread.id)), 'and no workspace was made')
      }).pipe(Effect.provideService(CurrentInvocation, alice)),
    )

  it.live(
    'names a command that lets the next turn start, on a full disk and for a broken repository',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const homes = yield* Effect.all([
          fs.makeTempDirectoryScoped({ prefix: 'notrecode-refused-home-' }),
          fs.makeTempDirectoryScoped({ prefix: 'notrecode-refused-home-' }),
        ])
        yield* refusedThenTurnedOff({ home: homes[0], minFreeGb: 1_000_000_000 }, yield* project, 'GB free')
        yield* refusedThenTurnedOff({ home: homes[1] }, yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-not-a-repo-' }), 'Fix the repository')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )
})

describe('a delegated batch with real isolated workspaces', () => {
  it.live(
    'two children each get their own workspace',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-isolated-batch-home-' })
        const root = yield* project
        const children = yield* Ref.make<ReadonlyArray<string>>([])
        yield* session(
          { home, children },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* kernel.invoke(threadsCreate, { title: 'parent', project: root })
            yield* kernel.invoke(messagesSend, { thread: parent.id, parts: [{ _tag: 'Text', text: 'Split the fruit count.' }] })
            const delegated = yield* kernel.invoke(agentDelegate, {
              threadId: parent.id,
              workspace: 'isolated',
              tasks: [
                { task: 'Task: apples', title: 'apples' },
                { task: 'Task: pears', title: 'pears' },
              ],
            })
            assert.lengthOf(delegated.children, 2)
            const paths = yield* Effect.forEach(delegated.children, child =>
              Effect.map(kernel.invokeEncoded('workspaces.get', { thread: child.threadId }), found => JSON.stringify(found)),
            )
            assert.lengthOf(new Set(paths), 2, 'each child has its own workspace')
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )

  it.live(
    'a batch whose workspaces cannot be created leaves no live child thread',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-isolated-batch-home-' })
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-not-a-repo-' })
        const children = yield* Ref.make<ReadonlyArray<string>>([])
        yield* session(
          { home, children },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* kernel.invoke(threadsCreate, { title: 'parent', project: root })
            yield* kernel.invoke(messagesSend, { thread: parent.id, parts: [{ _tag: 'Text', text: 'Split the fruit count.' }] })
            yield* Effect.flip(
              kernel.invoke(agentDelegate, {
                threadId: parent.id,
                workspace: 'isolated',
                tasks: [
                  { task: 'Task: apples', title: 'apples' },
                  { task: 'Task: pears', title: 'pears' },
                ],
              }),
            )
            const created = yield* Ref.get(children)
            for (const thread of created) {
              const found = yield* kernel.invoke(threadsGet, { thread })
              assert.isNotNull(found.archivedAt, `child ${thread} is archived`)
            }
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )
})
