import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { assertBrowserSafe } from '@notrecode/kernel-test/browser-safe'
import { repositoryRootOf } from '@notrecode/kernel-test/repository-root'

/**
 * `packages/sdk/README.md` says the `@notrecode/sdk/client` entry is browser-safe ("no Node module is imported; the global
 * `WebSocket` is used"), and nothing checked it. This walks the entry's import graph over the modules this repository
 * owns and fails on the first thing a browser cannot run: a `node:` builtin, a Node-only package, or a Node global.
 *
 * The periodic `sdk/browser-bundle` check bundles the same entry with a real bundler; this test is the cheap guard that
 * runs with every `pnpm test`.
 */

/**
 * Bare specifiers the browser build may resolve. Anything else is a decision, not an accident: add it here only with
 * the reason it is browser-safe (and a run of `pnpm run verify:periodic --only sdk/browser-bundle`).
 */
const browserSafe = new Set([
  'effect',
  // The client's own socket transport: `Socket.layerWebSocketConstructorGlobal` uses the global `WebSocket`.
  'effect/socket',
  // `SqlClient` interfaces only; the drivers (`@effect/sql-sqlite-node`, …) are separate packages and never imported here.
  'effect/sql',
  // Contract fingerprints hash with `Digest.layerWebCrypto`: the global WebCrypto every supported runtime has.
  'effect/crypto',
  '@notrecode/kernel',
  '@notrecode/transport/client',
])

/** Node-only packages a plausible edit would pull in: the platform layer, the socket library, and the server-side ones. */
const nodeOnly = new Set([
  '@effect/platform-node',
  'ws',
  '@notrecode/runtime',
  '@notrecode/plugin-host',
  '@notrecode/models',
  '@notrecode/agent-loop',
  '@notrecode/instructions',
  '@notrecode/memory',
  '@notrecode/mcp',
])

describe('sdk browser entry', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'the `/client` entry imports nothing Node-only, and its browser-safe imports are exactly the reviewed ones',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const repository = yield* repositoryRootOf(import.meta.url)
          const graph = yield* assertBrowserSafe({
            entry: path.join(repository, 'packages', 'sdk', 'src', 'remote.ts'),
            allowed: browserSafe,
            nodeOnly,
          })

          assert.isAtLeast(graph.modules.length, 4, 'the walk found no modules: check the entry path')
        }),
      // Reads ~10 modules and parses each.
      10_000,
    )
  })
})
