import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin, agentRun, agentsGet } from '@notrecode/agent-loop'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { ModelsConfig, modelsPlugin, scriptedModels } from '@notrecode/models'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { workspacePlugin } from '@notrecode/workspace'
import { workspacesGet } from '@notrecode/workspace/contracts'
import { initRepo, jjEnvironment } from '@notrecode/workspace-test/harness'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { integrationQueuePlugin } from '../src/index.ts'

/**
 * The agent loop, the workspace plugin and the landing queue in one kernel: a thread gets its workspace from its first
 * turn, and the agent is offered the queue's landing write, never the primitive beneath it.
 */
describe('automatic thread workspaces', () => {
  it.live(
    'the first agent.run provisions the workspace and the agent edits inside it, not the project root',
    () =>
      Effect.gen(function* () {
        const { root: project } = yield* initRepo
        const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ prefix: 'notrecode-auto-workspace-' })
        const turns = [{ toolCalls: [{ name: 'fs_write', params: { path: 'inside.txt', content: 'thread work\n' } }] }, { text: ['Done.'] }]
        // One layer for the whole test: a layer scoped to `makeKernel` would close the SQLite connection when it returns.
        const services = Layer.mergeAll(
          NodeServices.layer,
          SqlitePlatform.node({ filename: `${home}/kernel.db` }),
          Workspace.layer(project),
          ShellJobs.layer,
          Layer.succeed(ModelsConfig, {}),
        )
        const scenario = Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const kernel = yield* makeKernelWithBus([
            runsPlugin(),
            threadsPlugin,
            workspacePlugin({ environment: jjEnvironment, autoWorkspace: { projectRoot: project } }),
            toolsCorePlugin(),
            modelsPlugin({ usage: false }),
            // The exposed landing write an agent gets: `landing.enqueue` (the workspace plugin keeps `workspaces.integrate` Internal).
            integrationQueuePlugin(),
            scriptedModels({ turns }),
            agentLoopPlugin({ defaultModel: 'scripted/default' }),
          ])

          const thread = yield* kernel.invoke(threadsCreate, { title: 'auto workspace' })
          const missing = yield* Effect.flip(kernel.invoke(workspacesGet, { thread: thread.id }))
          assert.strictEqual(missing._tag, 'WorkspaceNotFound', 'threads.create does no workspace work')

          const agent = yield* kernel.invoke(agentsGet, { id: 'default' })
          const agentTools = agent.tools.map(tool => tool.operationId)
          assert.include(agentTools, 'landing.enqueue', 'the default agent gains landing.enqueue because the integration queue is loaded')
          assert.notInclude(agentTools, 'workspaces.integrate', 'the landing primitive is Internal: the agent is offered no such tool')

          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Write inside.txt.' }] })
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'completed')

          const workspace = yield* kernel.invoke(workspacesGet, { thread: thread.id })
          assert.isTrue(yield* fs.exists(workspace.path), 'the thread workspace exists once its first turn ran')
          assert.strictEqual(workspace.thread, thread.id)
          assert.strictEqual(workspace.base, 'main')
          assert.isTrue(yield* fs.exists(path.join(workspace.path, 'inside.txt')), 'the file lands in the thread workspace')
          assert.isFalse(yield* fs.exists(path.join(project, 'inside.txt')), 'the project root is untouched')
          assert.strictEqual(yield* fs.readFileString(path.join(workspace.path, 'inside.txt')), 'thread work\n')
        })
        return yield* Effect.provide(scenario, services)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
