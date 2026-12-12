import type { Migration } from '@maocode/storage'
import { Clock, Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { VersionProvider } from './version-contract.ts'
import { FleetPlan, type GrantVerdict, MaintenanceGrant, MaintenancePeer, MaintenanceReceipt, MaintenanceStoreFailure } from './maintenance-contract.ts'

/**
 * The durable side of maintenance consent: who may ask this installation to update its CLIs, which machines this one may
 * ask, and what each batch actually did. It lives in the installation database, so an approval, a revocation and a
 * receipt survive the process that recorded them — the plan's rule that a restart is not a cancellation or a success.
 */
export const maintenanceMigrations: ReadonlyArray<Migration> = [
  {
    id: '003-ai-accounts-maintenance-consent',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE ai_harness_grants (
          grant_id TEXT PRIMARY KEY,
          machine_id TEXT NOT NULL,
          recipient TEXT NOT NULL,
          issued_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          revoked_at INTEGER,
          providers TEXT,
          note TEXT NOT NULL
        )`,
      ),
    ),
  },
  {
    id: '004-ai-accounts-maintenance-peers',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE ai_harness_peers (
          peer_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          principal TEXT NOT NULL,
          machine_id TEXT NOT NULL,
          added_at INTEGER NOT NULL,
          note TEXT NOT NULL
        )`,
      ),
    ),
  },
  {
    id: '005-ai-accounts-maintenance-batches',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE ai_harness_receipts (
          receipt_id TEXT PRIMARY KEY,
          batch_id TEXT NOT NULL,
          plan_id TEXT NOT NULL,
          peer_id TEXT NOT NULL,
          machine_id TEXT NOT NULL,
          state TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          finished_at INTEGER NOT NULL,
          receipt TEXT NOT NULL
        )`,
      ),
    ),
  },
  {
    id: '006-ai-accounts-maintenance-fleet-plans',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE ai_harness_fleet_plans (
          plan_id TEXT PRIMARY KEY,
          plan TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        )`,
      ),
    ),
  },
  {
    // An enrollment recorded before this migration has no address, which is exactly what a null endpoint means: a machine
    // nothing is sent to until its owner enrolls where it answers.
    id: '007-ai-accounts-maintenance-peer-endpoints',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`ALTER TABLE ai_harness_peers ADD COLUMN url TEXT`.pipe(Effect.andThen(sql`ALTER TABLE ai_harness_peers ADD COLUMN token_ref TEXT`))),
    ),
  },
]

const storeFailure = (what: string) => () =>
  new MaintenanceStoreFailure({
    message: `could not ${what} in the maintenance tables`,
    hint: 'Check that the maocode database is writable and migrated (mao doctor), then retry: nothing was changed by this failure.',
  })

const GrantRow = Schema.Struct({
  grant_id: Schema.String,
  machine_id: Schema.String,
  recipient: Schema.String,
  issued_at: Schema.Number,
  expires_at: Schema.Number,
  revoked_at: Schema.NullOr(Schema.Number),
  providers: Schema.NullOr(Schema.String),
  note: Schema.String,
})

const PeerRow = Schema.Struct({
  peer_id: Schema.String,
  kind: MaintenancePeer.fields.kind,
  principal: Schema.String,
  machine_id: Schema.String,
  url: Schema.NullOr(Schema.String),
  token_ref: Schema.NullOr(Schema.String),
  added_at: Schema.Number,
  note: Schema.String,
})

const ReceiptRow = Schema.Struct({ receipt: Schema.String })

const FleetPlanRow = Schema.Struct({ plan: Schema.String })

const decodeProviders = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NullOr(Schema.Array(VersionProvider))))

/**
 * How a request stands against this installation's grants, from its own rows: `valid` needs an unrevoked, unexpired grant
 * for this recipient, issued for this machine, covering the CLIs asked about. One valid grant is enough; a revoked one is
 * never revived by another row.
 */
export class GrantPolicy {
  static readonly verdict = (input: {
    readonly grants: ReadonlyArray<MaintenanceGrant>
    readonly recipient: string
    readonly machineId: string
    readonly providers: ReadonlyArray<string> | undefined
    readonly now: number
  }): GrantVerdict => {
    const forRecipient = input.grants.filter(grant => grant.recipient === input.recipient)
    if (forRecipient.length === 0) return 'missing'
    const forMachine = forRecipient.filter(grant => grant.machineId === input.machineId)
    if (forMachine.length === 0) return 'foreign'
    const covers = (grant: MaintenanceGrant) => {
      // The provider names a caller asks about are plain strings; a grant's are the known ones, so read them widened.
      const covered: ReadonlyArray<string> = grant.providers ?? []
      return input.providers === undefined || grant.providers === null || input.providers.every(provider => covered.includes(provider))
    }
    if (forMachine.some(grant => grant.revokedAt === null && grant.expiresAt > input.now && covers(grant))) return 'valid'
    if (forMachine.some(grant => grant.revokedAt !== null)) return 'revoked'
    if (forMachine.some(grant => grant.expiresAt <= input.now)) return 'expired'
    return 'uncovered'
  }
}

export const makeMaintenanceStore = (sql: SqlClient.SqlClient) => {
  const listGrants = Effect.fn('maintenance grants')(function* (): Effect.fn.Return<ReadonlyArray<MaintenanceGrant>, MaintenanceStoreFailure> {
    const rows =
      yield* sql`SELECT grant_id, machine_id, recipient, issued_at, expires_at, revoked_at, providers, note FROM ai_harness_grants ORDER BY issued_at DESC`.pipe(
        Effect.mapError(storeFailure('read the maintenance grants')),
      )
    return yield* Effect.forEach(rows, row => {
      const decoded = Schema.decodeUnknownEffect(GrantRow)(row)
      return decoded.pipe(
        Effect.map((each): MaintenanceGrant => ({
          grantId: each.grant_id,
          machineId: each.machine_id,
          recipient: each.recipient,
          issuedAt: each.issued_at,
          expiresAt: each.expires_at,
          revokedAt: each.revoked_at,
          providers: each.providers === null ? null : decodeProviders(each.providers),
          note: each.note,
        })),
        Effect.mapError(storeFailure('read a maintenance grant')),
      )
    })
  })

  const putGrant = (grant: MaintenanceGrant) =>
    sql`INSERT OR REPLACE INTO ai_harness_grants (grant_id, machine_id, recipient, issued_at, expires_at, revoked_at, providers, note)
      VALUES (${grant.grantId}, ${grant.machineId}, ${grant.recipient}, ${grant.issuedAt}, ${grant.expiresAt}, ${grant.revokedAt}, ${grant.providers === null ? null : JSON.stringify(grant.providers)}, ${grant.note})`.pipe(
      Effect.asVoid,
      Effect.mapError(storeFailure('write the maintenance grant')),
    )

  const revokeGrant = Effect.fn('maintenance revoke')(function* (grantId: string) {
    const now = yield* Clock.currentTimeMillis
    yield* sql`UPDATE ai_harness_grants SET revoked_at = ${now} WHERE grant_id = ${grantId} AND revoked_at IS NULL`.pipe(
      Effect.mapError(storeFailure('revoke the maintenance grant')),
    )
    const grants = yield* listGrants()
    return Option.fromUndefinedOr(grants.find(grant => grant.grantId === grantId))
  })

  const listPeers = Effect.fn('maintenance peers')(function* (): Effect.fn.Return<ReadonlyArray<MaintenancePeer>, MaintenanceStoreFailure> {
    const rows = yield* sql`SELECT peer_id, kind, principal, machine_id, url, token_ref, added_at, note FROM ai_harness_peers ORDER BY added_at ASC`.pipe(
      Effect.mapError(storeFailure('read the enrolled machines')),
    )
    return yield* Effect.forEach(rows, row =>
      Schema.decodeUnknownEffect(PeerRow)(row).pipe(
        Effect.map((each): MaintenancePeer => ({
          peerId: each.peer_id,
          kind: each.kind,
          principal: each.principal,
          machineId: each.machine_id,
          endpoint: each.url === null || each.token_ref === null ? null : { url: each.url, tokenRef: each.token_ref },
          addedAt: each.added_at,
          note: each.note,
        })),
        Effect.mapError(storeFailure('read an enrolled machine')),
      ),
    )
  })

  const putPeer = (peer: MaintenancePeer) =>
    sql`INSERT OR REPLACE INTO ai_harness_peers (peer_id, kind, principal, machine_id, url, token_ref, added_at, note)
      VALUES (${peer.peerId}, ${peer.kind}, ${peer.principal}, ${peer.machineId}, ${peer.endpoint === null ? null : peer.endpoint.url}, ${peer.endpoint === null ? null : peer.endpoint.tokenRef}, ${peer.addedAt}, ${peer.note})`.pipe(
      Effect.asVoid,
      Effect.mapError(storeFailure('enroll the machine')),
    )

  const removePeer = (peerId: string) =>
    sql`DELETE FROM ai_harness_peers WHERE peer_id = ${peerId}`.pipe(Effect.asVoid, Effect.mapError(storeFailure('remove the enrolled machine')))

  const recordReceipt = (receipt: MaintenanceReceipt) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      // Bounded: the newest hundred batches are what a person reconciles; older receipts are not worth the rows.
      yield* sql`DELETE FROM ai_harness_receipts WHERE finished_at <= ${now - 30 * 24 * 60 * 60 * 1000}`
      yield* sql`INSERT OR REPLACE INTO ai_harness_receipts (receipt_id, batch_id, plan_id, peer_id, machine_id, state, started_at, finished_at, receipt)
        VALUES (${receipt.receiptId}, ${receipt.batchId}, ${receipt.planId}, ${receipt.peerId}, ${receipt.machineId}, ${receipt.state}, ${receipt.startedAt}, ${receipt.finishedAt}, ${JSON.stringify(receipt)})`
    }).pipe(Effect.asVoid, Effect.mapError(storeFailure('keep the update receipt')))

  const listReceipts = Effect.fn('maintenance receipts')(function* (
    limit: number,
  ): Effect.fn.Return<ReadonlyArray<MaintenanceReceipt>, MaintenanceStoreFailure> {
    const rows = yield* sql`SELECT receipt FROM ai_harness_receipts ORDER BY finished_at DESC LIMIT ${limit}`.pipe(
      Effect.mapError(storeFailure('read the update receipts')),
    )
    return yield* Effect.forEach(rows, row =>
      Schema.decodeUnknownEffect(ReceiptRow)(row).pipe(
        Effect.flatMap(each => Schema.decodeUnknownEffect(Schema.fromJsonString(MaintenanceReceipt))(each.receipt)),
        Effect.mapError(storeFailure('read an update receipt')),
      ),
    )
  })

  const keepFleetPlan = (plan: FleetPlan) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* sql`DELETE FROM ai_harness_fleet_plans WHERE expires_at <= ${now}`
      yield* sql`DELETE FROM ai_harness_fleet_plans WHERE plan_id NOT IN (
        SELECT plan_id FROM ai_harness_fleet_plans ORDER BY created_at DESC LIMIT 8
      )`
      yield* sql`INSERT OR REPLACE INTO ai_harness_fleet_plans (plan_id, plan, created_at, expires_at)
        VALUES (${plan.planId}, ${JSON.stringify(plan)}, ${plan.createdAt}, ${plan.expiresAt})`
    }).pipe(Effect.asVoid, Effect.mapError(storeFailure('keep the fleet plan')))

  const getFleetPlan = (planId: string) =>
    Effect.gen(function* () {
      const rows = yield* sql`SELECT plan FROM ai_harness_fleet_plans WHERE plan_id = ${planId}`
      const [first] = rows
      if (first === undefined) return Option.none<FleetPlan>()
      const row = yield* Schema.decodeUnknownEffect(FleetPlanRow)(first)
      const plan = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(FleetPlan))(row.plan)
      return Option.some(plan)
    }).pipe(Effect.mapError(storeFailure('read the fleet plan')))

  return { listGrants, putGrant, revokeGrant, listPeers, putPeer, removePeer, recordReceipt, listReceipts, keepFleetPlan, getFleetPlan }
}

export type MaintenanceStore = ReturnType<typeof makeMaintenanceStore>

/**
 * The id this installation answers as: a durable random id in the maocode home, created on first use. A grant issued on
 * one machine names it, so a grant copied elsewhere, or one issued for a machine that no longer exists, never matches.
 */
export const localMachineId = (deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path }) =>
  Effect.gen(function* () {
    const home = yield* Config.option(Config.String('NOTRECODE_HOME'))
    const userHome = yield* Config.option(Config.String('HOME'))
    const root = Option.isSome(home) ? home.value : deps.path.join(Option.getOrElse(() => '.')(userHome), '.maocode')
    const file = deps.path.join(root, 'harness-maintenance', 'machine-id')
    const existing = yield* deps.fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))
    if (existing.trim().length > 0) return existing.trim()
    const created = `machine-${globalThis.crypto.randomUUID()}`
    yield* deps.fs.makeDirectory(deps.path.dirname(file), { recursive: true }).pipe(
      Effect.andThen(deps.fs.writeFileString(file, `${created}\n`)),
      Effect.catchCause(() => Effect.void),
    )
    return created
  })
