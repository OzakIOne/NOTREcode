import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { Invocation } from '@notrecode/kernel/invocation'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { toolsCall, toolsIds } from '@notrecode/mcp/contracts/tools'
import { distributionBuiltins, local } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer } from 'effect'

const owner = human('owner', { channel: 'web' })
const callers: ReadonlyArray<readonly [string, Invocation]> = [
  ['an agent', agent('agent:default', { scope: { thread: 't1' }, onBehalfOf: owner.participant })],
  ['an MCP client', { ...owner, participant: { id: 'mcp:claude', kind: 'mcp', onBehalfOf: owner.participant } }],
]

/** The page's own live signals: an agent calls what `tools.call` offers, and neither is among it. */
describe('the signals only the page follows', () => {
  it.live(
    'an agent and an MCP client are refused `chrome.watch` and `threads.personWaits`',
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.makeTempDirectoryScoped({ prefix: 'page-signals-' }))
        const entries = (yield* distributionBuiltins())
          .filter(entry => ['mcp', 'threads', 'browser-use'].includes(entry.id))
          .map(entry => ({ ...entry, enabledByDefault: true }))
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const offered = (yield* kernel.invoke(toolsIds, { channel: 'tools' })).operations
          assert.includeMembers([...offered], ['chrome.session', 'threads.list'], 'both plugins run and offer their reads')
          for (const [who, caller] of callers)
            for (const operation of ['chrome.watch', 'threads.personWaits']) {
              const refused = yield* kernel.invoke(toolsCall, { operation }).pipe(withInvocation(caller), Effect.flip)
              assert.strictEqual(refused._tag, 'ToolNotExposed', `${who}, ${operation}`)
            }
        }).pipe(
          Effect.provide(
            local({ project: home, builtins: () => entries, pluginLoad: 'off', eventsBackend: 'in-process' }).pipe(
              Layer.provideMerge(NodeServices.layer),
              Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } }))),
            ),
          ),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots three plugins of the distribution.
    30_000,
  )
})
