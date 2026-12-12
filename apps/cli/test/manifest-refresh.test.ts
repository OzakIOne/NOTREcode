import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, Kernel, makeKernel } from '@maocode/kernel'
import { toolsList } from '@maocode/mcp/contracts'
import { local } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Path, Ref, type Scope } from 'effect'
import { exposedManifest } from '../src/exposed/manifest.ts'

// Building a kernel is a few hundred milliseconds of real work on a loaded machine; the assertions are on call counts.
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 30_000)

describe('exposed manifest refresh', () => {
  live('writes once, skips while the key and generation match, rewrites when the key changes', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-manifest-' })
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      yield* fs.makeDirectory(home, { recursive: true })
      yield* fs.makeDirectory(project, { recursive: true })
      const calls = yield* Ref.make(0)
      const listing = definePlugin({
        id: 'listing',
        version: '1.0.0',
        operations: [toolsList],
        setup: Effect.succeed([
          contribute(toolsList).impl({
            name: 'count',
            run: () =>
              Effect.gen(function* () {
                yield* Ref.update(calls, current => current + 1)
                return { tools: [], resources: [] }
              }),
          }),
        ]),
      })
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([listing])
        // No manifest yet: one write.
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 1)
        // Same key, same generation: nothing to rebuild.
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 1)
        // A config edit changes the signature: rebuild once, then skip again.
        yield* fs.writeFileString(path.join(home, 'config.json'), '{}')
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 2)
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 2)
      }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home, NOTRECODE_PROJECT: project } }))))
    }),
  )

  live('builds a manifest from the serving built-ins without resolving them again', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-manifest-builtins-' })
      const project = path.join(home, 'project')
      yield* fs.makeDirectory(project)
      let resolutions = 0
      const listing = definePlugin({
        id: 'listing',
        version: '1.0.0',
        operations: [toolsList],
        setup: Effect.succeed([contribute(toolsList).impl({ name: 'list', run: () => Effect.succeed({ tools: [], resources: [] }) })]),
      })
      const runtime = local({
        project,
        pluginLoad: 'off',
        builtins: [
          {
            id: 'listing',
            description: 'Manifest catalog fixture',
            enabledByDefault: true,
            resolve: () =>
              Effect.sync(() => {
                resolutions += 1
                return [listing]
              }),
          },
        ],
      })
      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* exposedManifest.refresh(kernel)
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(resolutions, 1)
      }).pipe(
        Effect.provide(runtime),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home, NOTRECODE_PROJECT: project } }))),
      )
    }),
  )

  live('keys the manifest on the CLI build that wrote it, not on its own source', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-manifest-build-' })
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      yield* fs.makeDirectory(home, { recursive: true })
      yield* fs.makeDirectory(project, { recursive: true })
      const calls = yield* Ref.make(0)
      const listing = definePlugin({
        id: 'listing',
        version: '1.0.0',
        operations: [toolsList],
        setup: Effect.succeed([
          contribute(toolsList).impl({
            name: 'count',
            run: () =>
              Effect.gen(function* () {
                yield* Ref.update(calls, current => current + 1)
                return { tools: [], resources: [] }
              }),
          }),
        ]),
      })
      /** Runs `effect` as the build `build`: the key reads the global while the refresh writes and compares. */
      const built = <A, E, R>(build: string | undefined, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Effect.ensuring(
          Effect.andThen(
            Effect.sync(() => {
              globalThis.MAO_BUILD_ID = build
            }),
            effect,
          ),
          Effect.sync(() => {
            globalThis.MAO_BUILD_ID = undefined
          }),
        )
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([listing])
        // A source run names no build: one write, then nothing while its key holds.
        yield* exposedManifest.refresh(kernel)
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 1)
        // Another build than the one that wrote the manifest is a different key: rebuild once, then skip again.
        yield* built('first-build', exposedManifest.refresh(kernel))
        assert.strictEqual(yield* Ref.get(calls), 2)
        yield* built('first-build', exposedManifest.refresh(kernel))
        assert.strictEqual(yield* Ref.get(calls), 2)
        yield* built('second-build', exposedManifest.refresh(kernel))
        assert.strictEqual(yield* Ref.get(calls), 3)
      }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home, NOTRECODE_PROJECT: project } }))))
    }),
  )
})
