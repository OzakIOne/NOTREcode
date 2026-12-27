import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { NotificationKinds } from '@notrecode/runtime-contracts/notifications'
import { runsPlugin } from '@notrecode/runs'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, FileSystem, Path } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { inboxAct, inboxList, type InboxItem } from '@notrecode/inbox/contracts'
import { makeInboxPlugin } from '@notrecode/inbox'
import { harnessUpdateAvailableKind, harnessUpdateProducer } from '../src/notification.ts'
import { checkHarnessUpdates } from '../src/update-check.ts'
import { accountsKernel, withEnv } from './harness.ts'
import { workspace } from './update-workspace.ts'

/**
 * The opt-in update check against a real kernel: a scratch machine whose `claude` is a real npm global package (2.1.314)
 * with a fixture `npm` that rewrites its version, a registry answering 2.1.400 through a `data:` URL, and the real inbox
 * center holding the notice. Nothing here touches a real install or a real registry.
 */

/** A registry client that answers every request with one npm `latest` document, never a real one. */
const registry = (version: string) =>
  Effect.gen(function* () {
    const underlying = yield* HttpClient.HttpClient

    return underlying.pipe(
      HttpClient.mapRequest(request => HttpClientRequest.setUrl(request, `data:application/json,${encodeURIComponent(JSON.stringify({ version }))}`)),
    )
  })

const owner = { id: 'owner', kind: 'human' } as const
const ownerInvocation = { participant: owner, scope: {}, correlationId: 'harness-update-check' }

/** A kernel holding ai-accounts and the real inbox, over one SQLite file, with the notice's kind registered. */
const kernelOf = (options: { readonly registryVersion: string }) =>
  Effect.gen(function* () {
    const client = yield* registry(options.registryVersion).pipe(Effect.provide(FetchHttpClient.layer))
    const { kernel } = yield* accountsKernel({
      // No `cli` override: the fixture CLIs on the scratch PATH are the ones the inventory reads.
      onlyNamedCli: true,
      httpClient: client,
      plugins: [
        threadsPlugin,
        runsPlugin(),
        makeInboxPlugin({
          notificationOwner: owner,
          notificationKinds: [{ kind: harnessUpdateAvailableKind, owner: { ...harnessUpdateProducer, installation: null } }],
        }),
      ],
    })

    return kernel
  })

const items = (kernel: KernelShape) => kernel.invoke(inboxList, { status: 'all' as const }).pipe(withInvocation(ownerInvocation))

const notices = (kernel: KernelShape) =>
  Effect.map(items(kernel), listed => listed.items.filter((item: InboxItem) => item.notification?.kind === harnessUpdateAvailableKind.id))

describe('the harness update notice', () => {
  it.live(
    'publishes one owner notice per CLI and release, plans then runs on its Update action, and closes it',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const work = yield* workspace()
          const kernel = yield* kernelOf({ registryVersion: '2.1.400' })
          const checked = yield* checkHarnessUpdates().pipe(Effect.provideService(Kernel, kernel), withEnv(work.env))
          assert.deepEqual(checked.published, [{ provider: 'claude', version: '2.1.400' }])

          const [first] = yield* notices(kernel)
          assert.include(first?.title, 'Claude Code 2.1.400 is available')
          assert.include(first?.body, 'untrusted')
          assert.strictEqual(first?.participant.id, owner.id)
          const action = first?.notification?.actions[0]
          assert.include(action, { id: 'update', label: 'Update', operation: 'harness.updateNow' })
          assert.include(action?.confirmation, { title: 'Update this CLI?', confirm: 'Update' })

          // A second pass over the same release is the same occurrence: one row, not two.
          yield* checkHarnessUpdates().pipe(Effect.provideService(Kernel, kernel), withEnv(work.env))
          assert.strictEqual((yield* notices(kernel)).length, 1)

          // The person confirms: the action plans, runs the installer and proves the version by re-reading the CLI.
          yield* kernel
            .invoke(inboxAct, { id: first?.id ?? '', eventId: first?.notification?.eventId ?? '', action: 'update', confirm: true })
            .pipe(withInvocation(ownerInvocation), withEnv(work.env))
          assert.strictEqual(yield* work.version('claude'), '2.1.400 (Claude Code)')
          assert.deepEqual(yield* work.installerLog(), ['install --global --ignore-scripts @anthropic-ai/claude-code@2.1.400'])
          // The card that asked is closed by the update it ran, so nothing keeps offering a release the machine has.
          const [after] = yield* notices(kernel)
          assert.isNotNull(after?.resolvedAt)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'offers nothing for a CLI notrecode cannot install, so no card leads to a dead button',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const work = yield* workspace()
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          // A Nix-owned copy: the executable resolves inside the store, which notrecode never writes.
          const store = path.join(work.root, 'nix', 'store', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-claude', 'bin')
          yield* fs.makeDirectory(store, { recursive: true })
          yield* fs.writeFileString(path.join(store, 'claude'), `#!/bin/sh\nprintf '2.1.314 (Claude Code)\\n'\n`)
          yield* fs.chmod(path.join(store, 'claude'), 0o755)
          yield* fs.remove(path.join(work.bin, 'claude'))
          yield* fs.symlink(path.join(store, 'claude'), path.join(work.bin, 'claude'))
          const kernel = yield* kernelOf({ registryVersion: '2.1.400' })
          const checked = yield* checkHarnessUpdates().pipe(Effect.provideService(Kernel, kernel), withEnv(work.env))
          assert.deepEqual(checked.published, [])
          assert.deepEqual(yield* notices(kernel), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'refuses a notice whose subject names no CLI: the action selects nothing rather than failing deeper',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const work = yield* workspace()
          const kernel = yield* kernelOf({ registryVersion: '2.1.400' })
          // A forged occurrence under the producer's own identity, with a subject id that is not a provider.
          yield* NotificationKinds.publish({
            kind: harnessUpdateAvailableKind,
            payload: { provider: 'not-a-cli', from: '1.0.0', to: '9.9.9', owner: 'npm' },
            audience: { _tag: 'Owner' },
            eventId: 'forged',
            subject: { kind: harnessUpdateAvailableKind.id, id: 'not-a-cli' },
            title: 'Not a CLI 9.9.9 is available',
            occurredAt: 1,
            actions: harnessUpdateAvailableKind.definition.actions?.map(action => action.descriptor) ?? [],
          }).pipe(withInvocation({ participant: harnessUpdateProducer, scope: {}, correlationId: 'forged' }), Effect.provideService(Kernel, kernel))
          const [forged] = yield* notices(kernel)
          yield* kernel
            .invoke(inboxAct, { id: forged?.id ?? '', eventId: forged?.notification?.eventId ?? '', action: 'update', confirm: true })
            .pipe(withInvocation(ownerInvocation), withEnv(work.env))
          // No provider selected means no row to update: nothing ran, and the CLI the machine has is untouched.
          assert.deepEqual(yield* work.installerLog(), [])
          assert.strictEqual(yield* work.version('claude'), '2.1.314 (Claude Code)')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
