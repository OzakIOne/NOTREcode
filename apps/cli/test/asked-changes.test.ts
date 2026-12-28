import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { distributionBuiltins } from '@notrecode/runtime'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { pluginsRevert } from '@notrecode/plugin-host/contracts'
import { pluginManagerBuiltin } from '@notrecode/plugin-manager/builtin'
import { GuardedCall, LoadsCode } from '@notrecode/tools-core/contracts'
import { Effect, type Schema } from 'effect'

type Given = Readonly<Record<string, Schema.Json>>

/** Calls an agent asks for first, whatever they are given. */
const always: ReadonlyArray<string> = [
  'fleet.run',
  'tests.run',
  'mcp.servers.add',
  'mcp.servers.enable',
  'mcp.servers.refresh',
  'plugins.install',
  'plugins.update',
  'plugins.sync',
  'plugins.enable',
  'plugins.disable',
  'plugins.remove',
  'plugins.configure',
  'plugins.revert',
  'plugins.create',
  'plugins.allowNetwork',
  'plugins.applyRecommended',
  'plugins.catalog.addSource',
  'packs.install',
  'packs.update',
  'packs.remove',
  'presets.apply',
  'presets.install',
  'sessions.settings.apply',
  'compute.provision',
  'landing.enqueue',
  'runs.compensate',
  'vcs.push',
]

/** Calls that only show what they would do until they are told to do it. */
const previewed: ReadonlyArray<{ readonly id: string; readonly shows: Given; readonly does: Given }> = [
  { id: 'plugins.publish', shows: { index: 'notrecode.catalog.json' }, does: { push: true } },
  { id: 'plugins.publish', shows: { push: false }, does: { write: true } },
  { id: 'presets.leave', shows: { name: 'zen' }, does: { name: 'zen', confirm: true } },
  { id: 'config.import', shows: { apply: false }, does: { apply: true, confirm: true } },
  { id: 'dsh.import', shows: { path: 'a', dryRun: true }, does: { path: 'a' } },
  { id: 'dsh.sync', shows: { dryRun: true }, does: {} },
  { id: 'installation.dropLocalChanges', shows: {}, does: { confirm: true } },
  { id: 'profiles.import', shows: {}, does: { apply: true } },
  { id: 'workspaces.landAll', shows: {}, does: { confirm: true } },
  { id: 'hosting.export', shows: {}, does: { confirm: true } },
  { id: 'threads.purge', shows: {}, does: { confirm: true } },
  { id: 'accounts.importFrom', shows: {}, does: { apply: true } },
  { id: 'accounts.mergeHomes', shows: {}, does: { apply: true } },
  { id: 'chatBridge.takeover', shows: {}, does: { confirm: true } },
  { id: 'chatBridge.move', shows: {}, does: { confirm: true } },
  { id: 'agentPresets.remove', shows: {}, does: { confirm: true } },
  { id: 'agentPresets.disable', shows: {}, does: { confirm: true } },
  { id: 'backlog.sync', shows: {}, does: { push: true } },
  { id: 'agents.send', shows: { to: 'thread:a', body: 'done' }, does: { to: 'notre://zThere/agent/reviewer', body: 'done' } },
  { id: 'agents.send', shows: { to: 'run:a', body: 'done' }, does: { to: 'thread:server:work/a', body: 'done' } },
  { id: 'messages.send', shows: { thread: 'a', parts: [] }, does: { thread: 'notre://zThere/thread/a', parts: [] } },
  { id: 'agent.steer', shows: { runId: 'a', text: 'go on' }, does: { runId: 'notre://zThere/thread/a/run/b', text: 'go on' } },
  { id: 'agent.steer', shows: { runId: 'a', text: 'go on' }, does: { runId: 'server:work/b', text: 'go on' } },
  { id: 'agent.run', shows: { threadId: 'a' }, does: { threadId: 'server:work/a' } },
  { id: 'agent.run', shows: { threadId: 'a', agent: 'reviewer' }, does: { threadId: 'a', agent: 'notre://zThere/agent/reviewer' } },
  { id: 'threads.subscribe', shows: { threadId: 'a' }, does: { threadId: 'a', subscriberThreadId: 'notre://zThere/thread/b' } },
  { id: 'threads.subscribe', shows: { threadId: 'a', subscriberThreadId: 'b' }, does: { threadId: 'a', subscriberThreadId: 'server:work/b' } },
]

describe('what changes the code that runs here, or runs on another machine', () => {
  it.live(
    'an agent asks before it, and a preview asks nothing',
    () =>
      Effect.gen(function* () {
        const builtins = yield* distributionBuiltins()
        const defined = yield* Effect.forEach(withConfigBuiltin([...builtins, pluginManagerBuiltin], {}), builtin => builtin.resolve({}))
        const operations = new Map([...defined.flat().flatMap(plugin => plugin.operations ?? []), pluginsRevert].map(operation => [operation.id, operation]))
        const asks = (id: string, given: Given) => {
          const operation = operations.get(id)
          return operation === undefined ? `${id} is not defined` : GuardedCall.asksAs(operation, given) !== undefined
        }

        // What changes the plugin code that runs here is one of them, whichever field makes it load.
        const loading = { apply: true, install: true, confirm: true }
        assert.deepStrictEqual(
          LoadsCode.ids.filter(id => !LoadsCode.does(id, loading) || asks(id, loading) !== true),
          [],
        )
        assert.deepStrictEqual(
          always.filter(id => asks(id, {}) !== true),
          [],
        )
        assert.deepStrictEqual(
          previewed.map(({ id, shows, does }) => [id, asks(id, shows), asks(id, does)]),
          previewed.map(({ id }) => [id, false, true]),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    // Loads the module of every plugin.
    60_000,
  )
})
