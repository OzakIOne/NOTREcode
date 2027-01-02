import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { distributionBuiltins, local } from '@notrecode/runtime'
import { runtimeSettings } from '@notrecode/runtime-contracts/settings'
import { ConfigProvider, Effect, FileSystem, Layer } from 'effect'
import { capabilities, cliBuiltins } from '../src/profile.ts'

/** What an operation that could change what a person is asked talks about, in its id or its description. */
const aboutAsking = /approv|permission|trust|unasked|standing|^profiles\.|^config\.|preset|polic|^installation\.restore|^plugins\./iu

/** The operations that talk about it and stay open to agents, by why. */
const open = {
  'the person chooses whether Browser use may act on NOTREcode pages in their Chrome (plans/09, 0hwt2zrw)': [
    'chrome.open',
    'chrome.click',
    'chrome.fill',
    'chrome.choose',
    'chrome.press',
  ],
  'asks a person by fingerprint in the window, which is the decision: the call only asks and nothing runs until a person touches it': [
    'approvedCommand.restart',
  ],
  'the spending guard checks person-only account switches before writing, while agents may still rename an account': ['accounts.update'],
  'writes settings or changes an installed plugin: what is marked for a person is compared before the write, whoever writes them, and a plugin change is a person’s to answer':
    [
      'config.set',
      'config.unset',
      'config.undo',
      'config.revert',
      'config.import',
      'config.write',
      'profiles.create',
      'profiles.update',
      'profiles.import',
      'sessions.settings.apply',
      'plugins.enable',
      'plugins.disable',
      'plugins.install',
      'plugins.update',
      'plugins.sync',
      'plugins.followRevert',
      'plugins.remove',
      'plugins.configure',
      'plugins.create',
      'plugins.edit.apply',
      'plugins.edit.undo',
      'plugins.allowNetwork',
      'plugins.applyRecommended',
      'packs.install',
      'packs.remove',
      'presets.apply',
      'presets.leave',
      'presets.install',
      'agents.save',
    ],
  'its own guard asks a person before an agent does it': [
    'agentPresets.create',
    'agentPresets.update',
    'agentPresets.remove',
    'agentPresets.disable',
    'agentPresets.enable',
    'agentPresets.set',
  ],
  'its own check refuses everyone but the people it names': [
    'envelopes.create',
    'envelopes.revoke',
    'reviews.accept',
    'accounts.guardHook.trust',
    'accounts.guardHook.revoke',
    'agent.codex.guardHook',
    'accounts.provision.approve',
  ],
  // A mark would fail the call; these answer a refusal their own way (trusted: false, a Share hint) and still tell the owner.
  'asks PersonGate in its implementation': ['vcs.source.trust', 'threads.approvals.set'],
  'can only make the asking stricter': ['mcp.approvals.revoke'],
  // It says "untrusted data" of the page, not "trust": a download changes nothing about what a person is asked.
  'downloads and stores a file a public page already shows': ['animations.save'],
  'runs another operation as the caller, behind that one’s own mark and guards': [
    'tools.call',
    'tui.call',
    'envelopes.invoke',
    'code.rename',
    'code.applyAction',
    'improve.apply',
    'codemode.run',
    'peers.thread.act',
    'peers.thread.approve',
    'peers.thread.manage',
    'federation.agents.remote.run',
  ],
  'lets someone in under their own name; who counts as a person is plans/work/unproven-caller.md': [
    'web.memberSignIn',
    'web.memberDecide',
    'web.denyAccess',
    'pairing.decide',
    'devices.pair',
    'devices.confirm',
    'devices.trust',
    'devices.askDecide',
    'capabilities.accept',
    'federation.agents.share',
    'orgs.joinPolicy.set',
    'orgs.hiring.set',
    'members.request',
    'members.decide',
    'members.joinDecide',
    'members.hire',
    'threads.share',
    'team.create',
    'team.join',
    'team.policy',
    'team.visibility',
    'chatBridge.guests',
    'invites.create',
    'invites.approve',
    'invites.code',
    'invites.phoneLink',
    'invites.admit',
    'invites.askLink',
    'multiplayer.revokeAll',
  ],
  'writes a draft folder and changes nothing that runs, so no person is asked': ['plugins.edit.start'],
  'only posts a card in a thread; installing is a person’s step behind its own mark': ['plugins.suggest'],
  'acts only in a project a person already trusts, asks that itself, and trusts none': ['runs.hostHeld'],
  'only mentions it': [
    'plans.start',
    'guards.compile',
    'agent.events',
    'installation.backup',
    'docklayout.presets.save',
    'docklayout.presets.apply',
    'docklayout.presets.remove',
    'web.redeem',
    'web.extend',
    'compositions.propose',
    'leftovers.declare',
    'plugins.whatsNewAck',
    'plugins.publish',
    'plugins.catalog.addSource',
    'plugins.catalog.removeSource',
    'config.changes',
    'backlog.dispatchOrder',
    'fleet.drain',
    'fleet.toolsUpdate',
    'fleet.toolsUpdateAll',
    'peers.ask',
    'federation.agents.remote.events',
    'portals.extend',
    'secrets.grants.propose',
    'pools.lease',
    'presence.setVisibility',
    'presence.overview',
    'drop.send',
    'accounts.provision.plan',
    'accounts.provision.send',
    'accounts.provision.revoke',
    'harness.install',
    'harness.fleetUpdate',
    'fabric.copy',
  ],
} satisfies Readonly<Record<string, ReadonlyArray<string>>>
const listed = new Set<string>(Object.values(open).flat())

describe('what can change the asking is marked for a person', () => {
  it.live(
    'every operation that could is marked `personOnly`, or listed with why not',
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.makeTempDirectoryScoped({ prefix: 'person-only-' }))
        const builtins = yield* distributionBuiltins()
        const running = yield* Effect.flatMap(Kernel, kernel => kernel.operations).pipe(
          Effect.provide(
            local({
              project: home,
              builtins: () => cliBuiltins({ enabled: new Set(capabilities), scripted: undefined, autoWorkspace: false })(builtins),
              pluginLoad: 'off',
              eventsBackend: 'in-process',
            }).pipe(Layer.provideMerge(NodeServices.layer), Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))),
          ),
        )
        // The ones that are off by default count as well: read, never started.
        const defined = yield* Effect.forEach(builtins, builtin => builtin.resolve({}))
        const operations = new Map([...defined.flat().flatMap(plugin => plugin.operations ?? []), ...running].map(operation => [operation.id, operation]))
        const unmarked = [...operations.values()]
          .filter(operation => operation.kind !== 'query' && operation.personOnly === undefined)
          .filter(operation => operation.approval === true || aboutAsking.test(`${operation.id} ${operation.description ?? ''}`))
          .map(operation => operation.id)
        assert.deepStrictEqual(
          unmarked.filter(id => !listed.has(id)),
          [],
          'can one of these end the asking? Mark it `personOnly`; if it cannot, list it with why',
        )
        assert.deepStrictEqual(
          [...listed].filter(id => !unmarked.includes(id)),
          [],
          'stale entries: marked, renamed or gone',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the whole plugin set once and loads the module of every other plugin.
    60_000,
  )

  it('every setting of approvals, trust and the profile choice is marked `person`', () => {
    const unmarked = Object.entries(runtimeSettings).filter(([key, setting]) => /^(?:approvals|trust|profile)\./u.test(key) && setting.person !== true)
    assert.deepStrictEqual(
      unmarked.map(([key]) => key),
      [],
    )
  })
})
