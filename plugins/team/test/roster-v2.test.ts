import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { LocalInstallation } from '@notrecode/federation'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { ResourceIds } from '@notrecode/federation/contracts'
import { startInstallation } from '@notrecode/federation/node'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, Exit, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { SignedRoster, teamCreate, teamInvite, teamJoin, teamList, teamPolicy, teamRepos, teamVisibility } from '../src/contracts.ts'
import { teamPlugin } from '../src/plugin.ts'
import { Roster } from '../src/roster.ts'
import { makeTeamStore } from '../src/store.ts'
import { services } from './harness.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/** Runs an operation as one participant: the shape `withInvocation` takes, so a Participant is never passed as an Invocation. */
const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: `test-${participant.id}` })

const root: Participant = { id: 'root', kind: 'human' }

/** Runs one process and fails the test when it exits non-zero, so setup failures name the command. */
const run = (cwd: string, command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd, stdin: 'ignore' }))
        // Drain stdout before waiting on the exit code: a full pipe would block the child.
        const stdout = yield* Stream.decodeText(handle.stdout).pipe(Stream.mkString)
        const exitCode = yield* handle.exitCode

        return { stdout, exitCode: Number(exitCode) }
      }),
    )
    assert.strictEqual(result.exitCode, 0, `${command} ${args.join(' ')}: ${result.stdout}`)
  })

/** One git repository whose `origin` remote is the shared repository identity a team is keyed by. */
const repository = (options: { readonly directory: string; readonly name: string; readonly url: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const project = path.join(options.directory, options.name)
    yield* fs.makeDirectory(project, { recursive: true })
    yield* run(project, 'git', ['init'])
    yield* run(project, 'git', ['remote', 'add', 'origin', options.url])

    return project
  })

/**
 * One in-process installation over the harness services: its own key, its own database, and the roster store itself, so a
 * test can write the row an older installation left behind.
 */
const installation = Effect.gen(function* () {
  const identities = yield* KeyIdentities
  const identity = yield* identities.generate
  const kernel = yield* makeKernelWithBus([threadsPlugin, teamPlugin]).pipe(Effect.provideService(LocalInstallation, { identity, url: 'http://127.0.0.1:9' }))
  const store = makeTeamStore({ sql: yield* SqlClient.SqlClient })

  return { identities, identity, kernel, store }
})

describe('team roster v2', () => {
  it.live('a v1 signed roster still verifies and reads as joinPolicy invite over one repository', () =>
    Effect.gen(function* () {
      const world = yield* installation
      const team = ResourceIds.of({ owner: world.identity.did, kind: 'team', id: WallClock.randomId() })
      // Exactly what a v1 installation signed: no `repos`, no `joinPolicy`, no member `person`.
      const payload = {
        team,
        name: 'Legacy app',
        repoKey: 'github.com/acme/app',
        version: 1,
        members: [{ installation: world.identity.did, url: 'http://127.0.0.1:9', participant: root.id, name: 'root', role: 'admin', joinedAt: 1 }],
        issuedAt: 1,
      } as const
      const signature = yield* world.identity.sign(payload)
      const signed = yield* Schema.decodeUnknownEffect(SignedRoster)({ roster: payload, signature })

      assert.isTrue(yield* Roster.verify({ identities: world.identities, signed }), 'the v1 signature covers a roster this contract still holds')
      assert.strictEqual(Roster.policyOf(signed.roster), 'invite', 'a v1 team is invite-only, whatever the v2 default is')
      assert.deepStrictEqual(Roster.reposOf(signed.roster), ['github.com/acme/app'], 'a v1 roster shares the one repository it names')
      assert.strictEqual(Roster.personOf(signed.roster.members[0]!), root.id, 'a v1 member is its own person')

      // The row an older installation left: the v2 columns are null, so nothing is re-signed into a different payload.
      yield* world.store.saveRoster({
        row: {
          team,
          owner: world.identity.did,
          own: true,
          project: null,
          name: 'Legacy app',
          repoKey: 'github.com/acme/app',
          repos: null,
          joinPolicy: null,
          version: 1,
          signature,
          issuedAt: 1,
          createdAt: 1,
        },
        members: signed.roster.members,
      })

      const listed = yield* world.kernel.invoke(teamList, {}).pipe(as(root))
      assert.isTrue(listed[0]?.verified, 'team.list verifies the v1 signature it kept, so a roster is never re-signed behind a person')
      assert.strictEqual(Roster.policyOf(listed[0]!.signed.roster), 'invite')
      assert.deepStrictEqual(Roster.reposOf(listed[0]!.signed.roster), ['github.com/acme/app'])
      assert.deepStrictEqual(listed[0]!.signed.roster.repos, undefined, 'the absent v1 field stays absent, which is why the signature holds')
      assert.deepStrictEqual(
        listed[0]!.people?.map(each => each.person),
        [root.id],
        'every member of a team this installation holds is grouped by person',
      )

      // The first change makes it a v2 roster: a new version, re-signed, still over the same repository.
      const policed = yield* world.kernel.invoke(teamPolicy, { team, joinPolicy: 'open' }).pipe(as(root))
      assert.strictEqual(policed.roster.version, 2)
      assert.notStrictEqual(policed.signature, signature)
      assert.strictEqual(Roster.policyOf(policed.roster), 'open')
      assert.deepStrictEqual(Roster.reposOf(policed.roster), ['github.com/acme/app'])
    }).pipe(Effect.provide(services)),
  )

  // Two git repositories and a roster re-read after each write: deterministic, but spawns a few processes.
  it.live(
    'a project of a second repository becomes visible after team.repos add, and stops after remove',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-team-repos-' })
        // A team installation reconciles its shares through the members plugin over federation's grants, as a real one does.
        const world = yield* startInstallation({ databasePath: path.join(directory, 'owner.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
        const first = yield* repository({ directory, name: 'app', url: 'git@github.com:acme/app.git' })
        const second = yield* repository({ directory, name: 'api', url: 'https://github.com/acme/api' })

        const created = yield* world.kernel.invoke(teamCreate, { project: first, name: 'Acme' }).pipe(as(root))
        const team = created.roster.team
        assert.deepStrictEqual(created.roster.repos, ['github.com/acme/app'], 'a new roster names the repository it was created for')
        assert.strictEqual(Roster.policyOf(created.roster), 'request', 'a new team is joinable on request')

        // A clone of another repository is not this team's: the refusal names both keys.
        const refused = yield* Effect.exit(world.kernel.invoke(teamVisibility, { team, project: second, level: 'team' }).pipe(as(root)))
        assert.isTrue(Exit.isFailure(refused))
        assert.include(JSON.stringify(refused), 'github.com/acme/api')

        const added = yield* world.kernel.invoke(teamRepos, { team, add: second }).pipe(as(root))
        assert.deepStrictEqual(added.roster.repos, ['github.com/acme/app', 'github.com/acme/api'], 'the project path is normalised into a key')
        assert.strictEqual(added.roster.version, created.roster.version + 1, 'a roster change is a new version')
        assert.strictEqual(added.roster.repoKey, 'github.com/acme/app', 'the first repository stays the roster key')

        const row = yield* world.kernel.invoke(teamVisibility, { team, project: second, level: 'team' }).pipe(as(root))
        assert.strictEqual(row.scope, 'project')
        assert.strictEqual(row.key, second)

        const removed = yield* world.kernel.invoke(teamRepos, { team, remove: 'github.com/acme/api' }).pipe(as(root))
        assert.deepStrictEqual(removed.roster.repos, ['github.com/acme/app'], 'a key is removed by the key team.list shows')
        const gone = yield* Effect.exit(world.kernel.invoke(teamVisibility, { team, project: second, level: 'team' }).pipe(as(root)))
        assert.isTrue(Exit.isFailure(gone), 'a repository the team no longer shares cannot become visible again')

        const last = yield* Effect.exit(world.kernel.invoke(teamRepos, { team, remove: 'github.com/acme/app' }).pipe(as(root)))
        assert.isTrue(Exit.isFailure(last), 'a team always shares at least one repository')
        assert.include(JSON.stringify(last), 'invalid')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // Two installations bind loopback ports and sign every request with Ed25519 keys: above the 2 s default under load.
  it.live(
    'a teammate’s two installations with the same person show as one person, and a member without one is its participant',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-team-people-' })
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
        const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite'), plugins: [teamPlugin] })
        const c = yield* startInstallation({ databasePath: path.join(directory, 'c.sqlite'), plugins: [teamPlugin] })
        const project = yield* repository({ directory, name: 'app', url: 'git@github.com:acme/app.git' })
        const owner = yield* a.participant('root')
        const other = yield* c.participant('eve')

        const created = yield* a.kernel.invoke(teamCreate, { project, name: 'Acme' }).pipe(as(owner))
        const team = created.roster.team
        assert.strictEqual(Roster.personOf(created.roster.members[0]!), owner.id, 'the creator acts for its own participant')

        // The owner's second machine joins as the same person; a teammate without a person is its own.
        const mine = yield* a.kernel.invoke(teamInvite, { team }).pipe(as(owner))
        const joined = yield* b.kernel.invoke(teamJoin, { url: a.url, code: mine.code, name: 'linux', person: owner.id }).pipe(as(owner))
        assert.strictEqual(Roster.personOf(joined.roster.members.find(member => member.installation === b.did)!), owner.id)
        const theirs = yield* a.kernel.invoke(teamInvite, { team }).pipe(as(owner))
        yield* c.kernel.invoke(teamJoin, { url: a.url, code: theirs.code, name: 'eve' }).pipe(as(other))

        const listed = yield* a.kernel.invoke(teamList, {}).pipe(as(owner))
        const people = listed[0]?.people ?? []
        assert.lengthOf(people, 2, 'two installations of one person are one person in team.list')
        const same = people.find(each => each.person === owner.id)
        assert.deepStrictEqual(same?.members.map(member => member.installation).sort(), [a.did, b.did].sort())
        const alone = people.find(each => each.person === other.id)
        assert.deepStrictEqual(
          alone?.members.map(member => member.installation),
          [c.did],
          'a member without a person is its own participant',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
