import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Installation, startInstallation } from '@notrecode/federation/node'
import { callersBesides } from '@notrecode/kernel-test/invocation'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { layerEnvSecrets } from '@notrecode/runtime-contracts/secrets'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { ConfigProvider, Effect, Fiber, FileSystem, Layer, Path, Schedule } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { secretsAudit, secretsGrantsApprove, secretsGrantsList, secretsGrantsPropose, secretsGrantsRevoke, secretsRun } from '../src/contracts.ts'
import { makeSecretSharingPlugin, type SecretSharingPluginOptions } from '../src/index.ts'
import { untilOwnerAnswers } from '../src/run.ts'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'

/**
 * Two real installations: the owner holds the key and the grants, the worker runs a program with it. The request is a
 * signed federation peer call over loopback; nothing is mocked. A sentinel value proves the key never reaches an
 * operation output, a table or the program's masked output.
 */

const sentinel = 'sentinel-discord-token-7f3a9c'

const as = (id: string, kind: 'human' | 'agent' = 'human'): Invocation => ({ participant: { id, kind }, scope: {}, correlationId: `corr-${id}` })
const owner = as('local')
const agent = as('claude', 'agent')

const withSecrets = (
  options: SecretSharingPluginOptions,
  env: Record<string, string>,
): Plugin<SqlClient.SqlClient | ChildProcessSpawner.ChildProcessSpawner> => {
  const plugin = makeSecretSharingPlugin(options)
  const secrets = layerEnvSecrets().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))))
  return definePlugin({ id: plugin.id, version: plugin.version, operations: plugin.operations ?? [], setup: plugin.setup.pipe(Effect.provide(secrets)) })
}

const start = (name: string, options: SecretSharingPluginOptions = {}, env: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: `notre-secret-sharing-${name}-` })
    return yield* startInstallation({ databasePath: path.join(directory, `${name}.sqlite`), plugins: [personOnlyPlugin, withSecrets(options, env)] })
  })

const pair = Effect.gen(function* () {
  const store = yield* start('owner', {}, { NOTRECODE_SECRET_DISCORD_TOKEN: sentinel })
  const worker = yield* start('worker', { leaseCheckMs: 50, retryMs: 10, waitMs: 1_000 })

  return { store, worker }
})

const approved = (store: Installation, worker: Installation, scope = 'bridge') =>
  Effect.gen(function* () {
    const proposed = yield* store.kernel
      .invoke(secretsGrantsPropose, { secret: 'DISCORD_TOKEN', machine: worker.did, machineLabel: 'build-box', scope })
      .pipe(withInvocation(agent))
    return yield* store.kernel.invoke(secretsGrantsApprove, { id: proposed.grant.id }).pipe(withInvocation(owner))
  })

const node = (script: string) => ['node', '-e', script]

/** Every cell of every sharing table, on a second connection: where a leaked value would sit. */
const tablesRaw = (installation: Installation) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const tables = ['secret_grants', 'secret_leases', 'secret_audit'] as const
    const rows = yield* Effect.forEach(tables, table => sql<ReadonlyArray<unknown>>`SELECT * FROM ${sql.literal(table)}`)

    return JSON.stringify(rows)
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: installation.databasePath })))

/** The sharing failure's reason, or the kernel error's tag when the call never reached the plugin. */
const reasonOf = (error: { readonly _tag: string; readonly reason?: unknown }) => (error._tag === 'SharingFailure' ? error.reason : error._tag)

const onNode = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provide(effect, NodeServices.layer)

describe('secret sharing between two machines', () => {
  it.live('an agent may propose a grant, only a person approves it', () =>
    onNode(
      Effect.scoped(
        Effect.gen(function* () {
          const { store, worker } = yield* pair
          const proposed = yield* store.kernel
            .invoke(secretsGrantsPropose, { secret: 'DISCORD_TOKEN', machine: worker.did, scope: 'bridge' })
            .pipe(withInvocation(agent))
          assert.strictEqual(proposed.grant.state, 'proposed')
          const again = yield* store.kernel
            .invoke(secretsGrantsPropose, { secret: 'DISCORD_TOKEN', machine: worker.did, scope: 'bridge' })
            .pipe(withInvocation(agent))
          assert.strictEqual(again.grant.id, proposed.grant.id)
          const refused = yield* store.kernel.invoke(secretsGrantsApprove, { id: proposed.grant.id }).pipe(withInvocation(agent), Effect.flip)
          assert.strictEqual(reasonOf(refused), 'OperationDenied')
          const done = yield* store.kernel.invoke(secretsGrantsApprove, { id: proposed.grant.id }).pipe(withInvocation(owner))
          assert.strictEqual(done.grant.state, 'active')
          assert.strictEqual(done.grant.approvedBy, 'local')
        }),
      ),
    ),
  )

  it.live('nobody approves or revokes a grant for a person; the person does', () =>
    onNode(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* start('owner')
          const { grant } = yield* store.kernel
            .invoke(secretsGrantsPropose, { secret: 'DISCORD_TOKEN', machine: 'did:key:zBuildBox', scope: 'bridge' })
            .pipe(withInvocation(agent))
          for (const participant of callersBesides('local')) {
            const as = withInvocation({ participant, scope: {}, correlationId: 'not-a-person' })
            const approve = yield* store.kernel.invoke(secretsGrantsApprove, { id: grant.id }).pipe(as, Effect.flip)
            const revoke = yield* store.kernel.invoke(secretsGrantsRevoke, { id: grant.id, confirm: true }).pipe(as, Effect.flip)
            assert.deepStrictEqual([reasonOf(approve), reasonOf(revoke)], ['OperationDenied', 'OperationDenied'], participant.id)
          }
          const done = yield* store.kernel.invoke(secretsGrantsApprove, { id: grant.id }).pipe(withInvocation(owner))
          assert.strictEqual(done.grant.state, 'active')
        }),
      ),
    ),
  )

  it.live('a granted run gets the value in its environment only, masked in its output, and leaves an audit row without it', () =>
    onNode(
      Effect.scoped(
        Effect.gen(function* () {
          const { store, worker } = yield* pair
          yield* approved(store, worker)
          const result = yield* worker.kernel
            .invoke(secretsRun, {
              owner: store.url,
              scope: 'bridge',
              secrets: [{ secret: 'DISCORD_TOKEN', env: 'BOT_TOKEN' }],
              command: node('console.log(process.env.BOT_TOKEN.length, process.env.BOT_TOKEN); console.error("err", process.env.BOT_TOKEN)'),
            })
            .pipe(withInvocation(owner))
          assert.strictEqual(result.exitCode, 0)
          assert.strictEqual(result.stdout.trim(), `${sentinel.length} [redacted:DISCORD_TOKEN]`)
          assert.strictEqual(result.stderr.trim(), 'err [redacted:DISCORD_TOKEN]')
          assert.strictEqual(result.waited, 0)
          assert.notInclude(JSON.stringify(result), sentinel)

          const audit = yield* store.kernel.invoke(secretsAudit, {}).pipe(withInvocation(owner))
          assert.deepStrictEqual(
            audit.entries.map(entry => [entry.secret, entry.machine, entry.scope, entry.outcome, entry.lease]),
            [['DISCORD_TOKEN', worker.did, 'bridge', 'granted', result.lease]],
          )
          assert.notInclude(JSON.stringify(audit), sentinel)
          const grants = yield* store.kernel.invoke(secretsGrantsList, {}).pipe(withInvocation(owner))
          assert.isNotNull(grants.grants[0]?.lastUsedAt ?? null)
          const raw = yield* tablesRaw(store)
          assert.notInclude(raw, sentinel)
        }),
      ),
    ),
  )

  it.live('no grant for that run kind: refused at once with the command that proposes one, and audited', () =>
    onNode(
      Effect.scoped(
        Effect.gen(function* () {
          const { store, worker } = yield* pair
          yield* approved(store, worker, 'bridge')
          const refused = yield* worker.kernel
            .invoke(secretsRun, { owner: store.url, scope: 'fleet', secrets: [{ secret: 'DISCORD_TOKEN' }], command: node('0') })
            .pipe(withInvocation(owner), Effect.flip)
          if (refused._tag !== 'SharingFailure') return assert.fail(refused._tag)
          assert.strictEqual(refused.reason, 'owner-refused')
          assert.include(refused.message, 'no active grant for DISCORD_TOKEN in scope fleet')
          assert.include(refused.hint, 'notre secrets grants propose DISCORD_TOKEN')
          const audit = yield* store.kernel.invoke(secretsAudit, {}).pipe(withInvocation(owner))
          assert.deepStrictEqual(
            audit.entries.map(entry => [entry.scope, entry.outcome, entry.reason]),
            [['fleet', 'refused', 'no-grant']],
          )
        }),
      ),
    ),
  )

  it.live('a run not rooted at the owner is refused, even with a grant', () =>
    onNode(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* start('owner', {}, { NOTRECODE_SECRET_DISCORD_TOKEN: sentinel })
          // A machine of somebody else's, who may run there: the owner's machine still refuses them the secret.
          const worker = yield* start('worker', { machineOwner: 'mallory', waitMs: 1_000 })
          yield* approved(store, worker)
          const refused = yield* worker.kernel
            .invoke(secretsRun, { owner: store.url, scope: 'bridge', secrets: [{ secret: 'DISCORD_TOKEN' }], command: node('0') })
            .pipe(withInvocation(as('mallory')), Effect.flip)
          if (refused._tag !== 'SharingFailure') return assert.fail(refused._tag)
          assert.include(refused.message, 'rooted at mallory')
        }),
      ),
    ),
  )

  it.live('revoking a grant previews first, then ends the lease and stops the running process', () =>
    onNode(
      Effect.scoped(
        Effect.gen(function* () {
          const { store, worker } = yield* pair
          const grant = yield* approved(store, worker)
          const running = yield* worker.kernel
            .invoke(secretsRun, { owner: store.url, scope: 'bridge', secrets: [{ secret: 'DISCORD_TOKEN' }], command: node('setInterval(() => {}, 1000)') })
            .pipe(withInvocation(owner), Effect.forkScoped)
          // Wait on the owner's own record of the resolution, then revoke.
          yield* store.kernel
            .invoke(secretsAudit, {})
            .pipe(withInvocation(owner), Effect.repeat({ until: audit => audit.entries.length > 0, schedule: Schedule.spaced('20 millis') }))
          const preview = yield* store.kernel.invoke(secretsGrantsRevoke, { id: grant.grant.id }).pipe(withInvocation(owner))
          assert.deepStrictEqual([preview.applied, preview.leases, preview.grant.state], [false, 1, 'active'])
          const revoked = yield* store.kernel.invoke(secretsGrantsRevoke, { id: grant.grant.id, confirm: true }).pipe(withInvocation(owner))
          assert.deepStrictEqual([revoked.applied, revoked.leases, revoked.grant.state], [true, 1, 'revoked'])
          const result = yield* Fiber.join(running)
          assert.strictEqual(result.stoppedBy, 'lease-ended')
        }),
      ),
    ),
  )
})

describe('waiting for the owner machine', () => {
  it.live('retries while the owner is unreachable, then answers how often it waited', () =>
    Effect.gen(function* () {
      let attempts = 0
      const call = Effect.suspend(() => {
        attempts += 1
        return attempts <= 2 ? Effect.fail({ _tag: 'HostUnreachable' }) : Effect.succeed('answer')
      })
      const result = yield* untilOwnerAnswers({ call, retryMs: 1, waitMs: 1_000 })
      assert.deepStrictEqual(result, { value: 'answer', waited: 2 })
    }),
  )

  it.live('gives up after the wait with "waiting for owner machine", never a cached value', () =>
    Effect.gen(function* () {
      const failed = yield* untilOwnerAnswers({ call: Effect.fail({ _tag: 'HostUnreachable' }), retryMs: 1, waitMs: 0 }).pipe(Effect.flip)
      assert.strictEqual(failed.reason, 'owner-unreachable')
      assert.include(failed.message, 'waiting for owner machine')
    }),
  )

  it.live('a refusal is not waited on', () =>
    Effect.gen(function* () {
      let attempts = 0
      const call = Effect.suspend(() => {
        attempts += 1
        return Effect.fail({ _tag: 'PeerCallFailed', error: { message: 'no grant', hint: 'propose one' } })
      })
      const failed = yield* untilOwnerAnswers({ call, retryMs: 1, waitMs: 1_000 }).pipe(Effect.flip)
      assert.deepStrictEqual([failed.reason, failed.message, attempts], ['owner-refused', 'no grant', 1])
    }),
  )
})
