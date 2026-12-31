import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { distributionMounts } from '../src/distribution-entries.ts'

/** Every HTTP route the shipped plugins declare. Written out, so a route the index loses on its way to the server is red. */
const routes = [
  'agent-runtimes /agent-runtimes/shell-hook',
  'artifacts /artifacts/',
  'chat-bridge /chat-bridge/events/',
  'chat-bridge /chat-bridge/relay',
  'mcp /mcp',
  'share-links /share/',
  'triggers /hooks/',
]

describe('the routes of the shipped plugins', () => {
  // reason: imports the built-in entry of every shipped plugin and the module of every route once
  it.effect(
    'a source run finds each in the plugin index, with a module that serves it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const mounts = yield* distributionMounts({ home: yield* fs.makeTempDirectoryScoped() })
        assert.deepStrictEqual(mounts.map(mount => `${mount.plugin} ${mount.prefix}`).sort(), routes)
        const modules = yield* Effect.forEach(mounts, mount => Effect.promise(mount.load), { concurrency: 'unbounded' })
        assert.deepStrictEqual(
          modules.map(module => typeof module.httpMount),
          routes.map(() => 'function'),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
