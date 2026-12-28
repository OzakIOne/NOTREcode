import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { CallerGrant, withInvocation } from '@notrecode/kernel/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { projectsAdd } from '@notrecode/threads/projects'
import { Effect, FileSystem, Path, Layer } from 'effect'
import { ShellJobs, toolsCorePlugin, Workspace } from '../src/index.ts'
import { fsMentions } from '../src/contracts.ts'
import { alice } from './harness.ts'

it.live('project mentions resolve only readable projects and never fall back to the server directory', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const raw = yield* fs.makeTempDirectoryScoped()
    const root = yield* fs.realPath(raw)
    const project = path.join(root, 'chosen')
    yield* fs.makeDirectory(project)
    yield* fs.writeFileString(path.join(root, 'other.ts'), '')
    yield* fs.writeFileString(path.join(project, 'selected.ts'), 'never returned')
    const kernel = yield* makeKernelWithBus([threadsPlugin, toolsCorePlugin()]).pipe(Effect.provide(Layer.merge(Workspace.layer(root), ShellJobs.layer)))
    yield* kernel.invoke(projectsAdd, { path: project })
    const names = (project: string) =>
      kernel.invoke(fsMentions, { project }).pipe(withInvocation(alice), Effect.provideService(CallerGrant, new Set(['projects.browse', 'fs.mentions'])))
    assert.deepStrictEqual((yield* names(project)).paths, ['selected.ts'])
    assert.deepStrictEqual((yield* names(root)).paths, [])
    assert.deepStrictEqual((yield* names('unknown')).paths, [])
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.scoped, Effect.provide(NodeServices.layer)),
)
