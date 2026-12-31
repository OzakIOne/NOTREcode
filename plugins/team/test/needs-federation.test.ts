import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { LocalInstallation } from '@notrecode/federation'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'

import { makeMembersPlugin } from '@notrecode/members'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { TeamFailure, teamCreate, teamVisibility } from '../src/contracts.ts'
import { teamPlugin } from '../src/plugin.ts'
import { initRepo, services } from './harness.ts'

/**
 * Threads, the team plugin and the real members plugin, over one installation identity, with no federation loaded: the
 * shape `makeTeamKernel` builds, widened to members, whose setup needs the SQL client the shared layers provide.
 */
const makeKernelWithoutFederation = Effect.gen(function* () {
  const identities = yield* KeyIdentities
  const identity = yield* identities.generate
  return yield* makeKernelWithBus([threadsPlugin, teamPlugin, makeMembersPlugin()]).pipe(
    Effect.provideService(LocalInstallation, { identity, url: 'http://127.0.0.1:9' }),
  )
})

describe('team visibility without federation', () => {
  // A real jj repository, a kernel and two plugins: the roster read is a file, not a fixture.
  it.live(
    'without federation, a visibility level names federation and the command that enables it',
    () =>
      Effect.gen(function* () {
        const repo = yield* initRepo
        yield* repo.text(['git', 'remote', 'add', 'origin', 'git@github.com:acme/app.git'])
        const kernel = yield* makeKernelWithoutFederation
        const team = yield* kernel.invoke(teamCreate, { project: repo.root, name: 'Acme app' })
        const thread = yield* kernel.invoke(threadsCreate, { title: 'Team plan', project: repo.root })

        const refused = yield* Effect.flip(kernel.invoke(teamVisibility, { team: team.roster.team, thread: thread.id, level: 'team' }))

        assert.instanceOf(refused, TeamFailure)
        if (!(refused instanceof TeamFailure)) return assert.fail('a share refusal is a TeamFailure')
        assert.strictEqual(refused.reason, 'forbidden')
        assert.include(refused.message, 'shares.list needs the federation plugin')
        assert.include(refused.hint, 'notre plugins enable federation')
      }).pipe(Effect.provide(services)),
    30_000,
  )
})
