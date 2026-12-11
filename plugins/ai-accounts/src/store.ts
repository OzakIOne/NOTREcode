import type { Migration } from '@maocode/storage'
import { Effect, Option, PubSub, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { AccountSlug } from './account-slug.ts'
import { Account, type AccountChange, AccountKind, AccountStoreFailure, AuthStatus, Quota } from './contracts.ts'

/**
 * Whether an id is one the old default derivation made, rather than one a person typed: a DSH import slug
 * (`claude_work_<32 hex>`, `opencode-go_mathias`), an adopted `<kind>-default`, an `<kind>-1` from `accounts.add`, or
 * the route `claude-work` a DSH instance named itself.
 */
const oldDefaultId = (id: string) =>
  id.includes('_') || id.endsWith('-default') || /^[a-z0-9]+-\d+$/u.test(id) || /^(claude|codex|opencode|copilot|vibe)-work$/u.test(id)

/** Whether another plugin's table exists yet (this plugin's migration may run before that plugin's own). */
const hasTable = (sql: SqlClient.SqlClient, name: string) =>
  sql<{ readonly name: string }>`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${name}`.pipe(Effect.map(found => found.length > 0))

/** Moves one account to its new id across its own tables and the two places that keep the id as a plain column. */
const renameAccount = Effect.fn('ai accounts rename account')(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly from: string
  readonly to: string
  readonly usage: boolean
  readonly receipts: boolean
}) {
  const sql = options.sql
  yield* sql`INSERT INTO ai_accounts (id, kind, display_name, host, profile_dir, profile_owned, secret, provider, enabled, priority, labels, allow_extra_usage, created_at)
      SELECT ${options.to}, kind, display_name, host, profile_dir, profile_owned, secret, provider, enabled, priority, labels, allow_extra_usage, created_at FROM ai_accounts WHERE id = ${options.from}`
  yield* sql`UPDATE ai_accounts_state SET account_id = ${options.to} WHERE account_id = ${options.from}`
  yield* sql`UPDATE ai_accounts_sticky SET account_id = ${options.to} WHERE account_id = ${options.from}`
  yield* sql`UPDATE ai_accounts_model_settings SET account_id = ${options.to} WHERE account_id = ${options.from}`
  if (options.usage) yield* sql`UPDATE usage_entries SET account = ${options.to} WHERE account = ${options.from}`
  if (options.receipts) yield* sql`UPDATE ai_provision_receipts SET account = ${options.to} WHERE account = ${options.from}`
  yield* sql`DELETE FROM ai_accounts WHERE id = ${options.from}`
  yield* sql`INSERT INTO ai_account_ids (old_id, new_id) VALUES (${options.from}, ${options.to})`
})

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-ai-accounts',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE ai_accounts (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            display_name TEXT NOT NULL,
            host TEXT NOT NULL,
            profile_dir TEXT,
            profile_owned INTEGER NOT NULL,
            secret TEXT,
            provider TEXT,
            enabled INTEGER NOT NULL,
            priority INTEGER NOT NULL,
            labels TEXT NOT NULL,
            allow_extra_usage INTEGER NOT NULL,
            created_at INTEGER NOT NULL
          )`,
          sql`CREATE TABLE ai_accounts_state (
            account_id TEXT PRIMARY KEY REFERENCES ai_accounts (id) ON DELETE CASCADE,
            auth TEXT,
            quota TEXT,
            exhausted_until INTEGER,
            exhausted_reason TEXT,
            last_used_at INTEGER
          )`,
          sql`CREATE TABLE ai_accounts_sticky (
            thread_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            account_id TEXT NOT NULL REFERENCES ai_accounts (id) ON DELETE CASCADE,
            PRIMARY KEY (thread_id, kind)
          )`,
        ]),
      ),
    ),
  },
  {
    // A person's choice of account for a thread ("Use this account for this thread"): routing takes it under every
    // strategy while it is usable, and a fallback never overwrites it.
    id: '008-ai-accounts-thread-pin',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => sql`ALTER TABLE ai_accounts_sticky ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`),
  },
  {
    // The AI accounts panel's per-account model settings (shown, favourites, order, efforts, windows, custom models):
    // one JSON document per account, decoded through `StoredModelSettings` on every read.
    id: '009-ai-accounts-model-settings',
    run: Effect.flatMap(
      Effect.service(SqlClient.SqlClient),
      sql => sql`CREATE TABLE ai_accounts_model_settings (
        account_id TEXT PRIMARY KEY REFERENCES ai_accounts (id) ON DELETE CASCADE,
        settings TEXT NOT NULL
      )`,
    ),
  },
  {
    // The default account id used to be the route it came from (`claude_work_<32 hex>`), which names every Claude
    // account "work" and says nothing a person can read. An id that derivation made becomes `<provider>-<label slug>`
    // (`claude-a`), unique with a numeric suffix; a person's own id is left alone. Every reference to the old ids follows
    // in the same boot (`./account-id-sweep.ts`), which consumes the mapping recorded here.
    id: '010-ai-accounts-slugs',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const rows = yield* sql<{
        readonly id: string
        readonly kind: string
        readonly display_name: string
        readonly provider: string | null
      }>`SELECT id, kind, display_name, provider FROM ai_accounts ORDER BY created_at ASC, id ASC`
      const taken = new Set(rows.map(row => row.id))
      const renames: Array<{ readonly from: string; readonly to: string }> = []
      for (const row of rows) {
        if (!oldDefaultId(row.id)) continue
        const account = { kind: Schema.is(AccountKind)(row.kind) ? row.kind : ('api' as const), provider: row.provider }
        const to = AccountSlug.unique(
          AccountSlug.of({ provider: AccountSlug.providerOf(account), label: AccountSlug.labelOf({ displayName: row.display_name, source: row.id, account }) }),
          taken,
        )
        if (to === row.id) continue
        taken.delete(row.id)
        taken.add(to)
        renames.push({ from: row.id, to })
      }
      if (renames.length === 0) return
      yield* sql`CREATE TABLE IF NOT EXISTS ai_account_ids (old_id TEXT PRIMARY KEY, new_id TEXT NOT NULL)`
      const usage = yield* hasTable(sql, 'usage_entries')
      const receipts = yield* hasTable(sql, 'ai_provision_receipts')
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one account at a time: the child rows must move before its own row is deleted
      for (const rename of renames) yield* renameAccount({ sql, from: rename.from, to: rename.to, usage, receipts })
    }),
  },
]

/** One account's own model settings as stored; `inherit` pauses the rest without dropping it. */
export const StoredModelSettings = Schema.Struct({
  inherit: Schema.Boolean,
  defaultEffort: Schema.NullOr(Schema.String),
  hidden: Schema.Array(Schema.String),
  favorites: Schema.Array(Schema.String),
  order: Schema.Array(Schema.String),
  efforts: Schema.Record(Schema.String, Schema.String),
  contextWindows: Schema.Record(Schema.String, Schema.Int),
  custom: Schema.Array(Schema.String),
})
export type StoredModelSettings = typeof StoredModelSettings.Type

/** A new account inherits the provider defaults, as DSH's do, with nothing of its own yet. */
export const defaultModelSettings: StoredModelSettings = {
  inherit: true,
  defaultEffort: null,
  hidden: [],
  favorites: [],
  order: [],
  efforts: {},
  contextWindows: {},
  custom: [],
}

const decodeModelSettings = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredModelSettings))
const encodeModelSettings = Schema.encodeEffect(Schema.fromJsonString(StoredModelSettings))

const AccountRow = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  display_name: Schema.String,
  host: Schema.String,
  profile_dir: Schema.NullOr(Schema.String),
  profile_owned: Schema.Number,
  secret: Schema.NullOr(Schema.String),
  provider: Schema.NullOr(Schema.String),
  enabled: Schema.Number,
  priority: Schema.Number,
  labels: Schema.String,
  allow_extra_usage: Schema.Number,
  created_at: Schema.Number,
})
type AccountRow = typeof AccountRow.Type

const StateRow = Schema.Struct({
  account_id: Schema.String,
  auth: Schema.NullOr(Schema.String),
  quota: Schema.NullOr(Schema.String),
  exhausted_until: Schema.NullOr(Schema.Number),
  exhausted_reason: Schema.NullOr(Schema.String),
  last_used_at: Schema.NullOr(Schema.Number),
})

const decodeAccount = Schema.decodeUnknownEffect(Account)
const decodeAuth = Schema.decodeUnknownEffect(Schema.fromJsonString(AuthStatus))
const decodeQuota = Schema.decodeUnknownEffect(Schema.fromJsonString(Quota))
const encodeAuth = Schema.encodeEffect(Schema.fromJsonString(AuthStatus))
const encodeQuota = Schema.encodeEffect(Schema.fromJsonString(Quota))
const decodeLabels = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.String)))

export interface StoredAccount {
  readonly account: Account
  /** True when maocode created the profile directory, so `deleteProfile` may remove it. */
  readonly profileOwned: boolean
}

export interface AccountState {
  readonly auth: AuthStatus | null
  readonly quota: Quota | null
  readonly exhaustedUntil: number | null
  readonly exhaustedReason: string | null
  readonly lastUsedAt: number | null
}

const emptyState: AccountState = { auth: null, quota: null, exhaustedUntil: null, exhaustedReason: null, lastUsedAt: null }

const storeFailure = (what: string) => () =>
  new AccountStoreFailure({
    message: `could not ${what} in the accounts table`,
    hint: 'Check that the maocode database is writable and migrated (mao doctor), then retry.',
  })

const fromRow = (row: AccountRow) =>
  Effect.gen(function* () {
    const labels = yield* decodeLabels(row.labels)
    const account = yield* decodeAccount({
      id: row.id,
      kind: row.kind,
      displayName: row.display_name,
      host: row.host,
      profileDir: row.profile_dir,
      secret: row.secret,
      provider: row.provider,
      enabled: row.enabled === 1,
      priority: row.priority,
      labels,
      allowExtraUsage: row.allow_extra_usage === 1,
      createdAt: row.created_at,
    })
    return { account, profileOwned: row.profile_owned === 1 }
  })

const nullable = <A, E>(value: string | null, decode: (value: string) => Effect.Effect<A, E>) =>
  value === null ? Effect.succeed(null) : Effect.orElseSucceed(decode(value), () => null)

/**
 * The accounts table and the per-account routing state, over the `SqlClient` the entry point provides. Every write that
 * lands is published on `changed` (`accounts.watch`), so every view of the accounts reads them again at once instead of
 * on its next poll.
 */
export const makeStore = (options: { readonly sql: SqlClient.SqlClient; readonly changed: PubSub.PubSub<AccountChange> }) => {
  const sql = options.sql
  const announce =
    (account: string, change: AccountChange['change']) =>
    <A, E, R>(write: Effect.Effect<A, E, R>) =>
      Effect.tap(write, () => PubSub.publish(options.changed, { account, change }))
  const rows = (query: Effect.Effect<ReadonlyArray<unknown>, unknown>) =>
    Effect.flatMap(query, found => Effect.forEach(found, row => Effect.flatMap(Schema.decodeUnknownEffect(AccountRow)(row), fromRow)))

  const list = (filter: { readonly kind?: string; readonly host?: string; readonly enabled?: boolean }) =>
    rows(sql`SELECT * FROM ai_accounts ORDER BY priority ASC, created_at ASC, id ASC`).pipe(
      Effect.map(found =>
        found.filter(
          stored =>
            (filter.kind === undefined || stored.account.kind === filter.kind) &&
            (filter.host === undefined || stored.account.host === filter.host) &&
            (filter.enabled === undefined || stored.account.enabled === filter.enabled),
        ),
      ),
      Effect.mapError(storeFailure('read accounts')),
    )

  const get = (id: string) =>
    rows(sql`SELECT * FROM ai_accounts WHERE id = ${id}`).pipe(
      Effect.map(found => Option.fromNullishOr(found[0])),
      Effect.mapError(storeFailure('read the account')),
    )

  const insert = (stored: StoredAccount) =>
    Effect.gen(function* () {
      const account = stored.account
      yield* sql`INSERT INTO ai_accounts (id, kind, display_name, host, profile_dir, profile_owned, secret, provider, enabled, priority, labels, allow_extra_usage, created_at)
        VALUES (${account.id}, ${account.kind}, ${account.displayName}, ${account.host}, ${account.profileDir}, ${stored.profileOwned ? 1 : 0}, ${account.secret},
          ${account.provider}, ${account.enabled ? 1 : 0}, ${account.priority}, ${JSON.stringify(account.labels)}, ${account.allowExtraUsage ? 1 : 0}, ${account.createdAt})`
      yield* sql`INSERT INTO ai_accounts_state (account_id) VALUES (${account.id})`
    }).pipe(sql.withTransaction, Effect.mapError(storeFailure('add the account')), announce(stored.account.id, 'added'))

  const setEnabled = (id: string, enabled: boolean) =>
    sql`UPDATE ai_accounts SET enabled = ${enabled ? 1 : 0} WHERE id = ${id}`.pipe(
      Effect.asVoid,
      Effect.mapError(storeFailure('update the account')),
      announce(id, 'updated'),
    )

  const update = (id: string, change: { readonly displayName: string; readonly allowExtraUsage: boolean }) =>
    sql`UPDATE ai_accounts SET display_name = ${change.displayName}, allow_extra_usage = ${change.allowExtraUsage ? 1 : 0} WHERE id = ${id}`.pipe(
      Effect.asVoid,
      Effect.mapError(storeFailure('update the account')),
      announce(id, 'updated'),
    )

  /** Rewrites the priorities of `ids` to 0, 1, 2… in that order, in one transaction. */
  const reorder = (ids: ReadonlyArray<string>) =>
    Effect.forEach(ids, (id, index) => sql`UPDATE ai_accounts SET priority = ${index} WHERE id = ${id}`, { discard: true }).pipe(
      sql.withTransaction,
      Effect.mapError(storeFailure('reorder the accounts')),
      Effect.tap(() =>
        PubSub.publishAll(
          options.changed,
          ids.map(account => ({ account, change: 'updated' as const })),
        ),
      ),
    )

  /** The account's own model settings, or the defaults before it has any (a row that no longer decodes reads as defaults). */
  const modelSettings = (id: string) =>
    sql<{ readonly settings: string }>`SELECT settings FROM ai_accounts_model_settings WHERE account_id = ${id}`.pipe(
      Effect.mapError(storeFailure('read the model settings')),
      Effect.flatMap(found => {
        const row = found[0]
        return row === undefined ? Effect.succeed(defaultModelSettings) : Effect.orElseSucceed(decodeModelSettings(row.settings), () => defaultModelSettings)
      }),
    )

  const saveModelSettings = (id: string, settings: StoredModelSettings) =>
    Effect.flatMap(
      encodeModelSettings(settings),
      json => sql`INSERT INTO ai_accounts_model_settings (account_id, settings) VALUES (${id}, ${json})
        ON CONFLICT (account_id) DO UPDATE SET settings = excluded.settings`,
    ).pipe(Effect.asVoid, Effect.mapError(storeFailure('record the model settings')), announce(id, 'updated'))

  const remove = (id: string) =>
    Effect.all([
      sql`DELETE FROM ai_accounts_model_settings WHERE account_id = ${id}`,
      sql`DELETE FROM ai_accounts_sticky WHERE account_id = ${id}`,
      sql`DELETE FROM ai_accounts_state WHERE account_id = ${id}`,
      sql`DELETE FROM ai_accounts WHERE id = ${id}`,
    ]).pipe(sql.withTransaction, Effect.asVoid, Effect.mapError(storeFailure('remove the account')), announce(id, 'removed'))

  const states = (ids: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const found = yield* sql`SELECT * FROM ai_accounts_state`
      const decoded = yield* Effect.forEach(found, raw =>
        Effect.gen(function* () {
          const row = yield* Schema.decodeUnknownEffect(StateRow)(raw)
          const state: AccountState = {
            auth: yield* nullable(row.auth, decodeAuth),
            quota: yield* nullable(row.quota, decodeQuota),
            exhaustedUntil: row.exhausted_until,
            exhaustedReason: row.exhausted_reason,
            lastUsedAt: row.last_used_at,
          }
          return [row.account_id, state] as const
        }),
      )
      const byId = new Map(decoded)
      return new Map(ids.map(id => [id, byId.get(id) ?? emptyState]))
    }).pipe(Effect.mapError(storeFailure('read account state')))

  const state = (id: string) => Effect.map(states([id]), found => found.get(id) ?? emptyState)

  const saveAuth = (status: AuthStatus) =>
    Effect.flatMap(encodeAuth(status), json => sql`UPDATE ai_accounts_state SET auth = ${json} WHERE account_id = ${status.account}`).pipe(
      Effect.asVoid,
      Effect.mapError(storeFailure('record the auth status')),
      announce(status.account, 'state'),
    )

  const saveQuota = (quota: Quota) =>
    Effect.flatMap(encodeQuota(quota), json => sql`UPDATE ai_accounts_state SET quota = ${json} WHERE account_id = ${quota.account}`).pipe(
      Effect.asVoid,
      Effect.mapError(storeFailure('record the quota')),
      announce(quota.account, 'state'),
    )

  const markExhausted = (id: string, until: number | null, reason: string | null) =>
    sql`UPDATE ai_accounts_state SET exhausted_until = ${until}, exhausted_reason = ${reason} WHERE account_id = ${id}`.pipe(
      Effect.asVoid,
      Effect.mapError(storeFailure('record the exhaustion')),
      announce(id, 'state'),
    )

  const touch = (id: string, at: number) =>
    sql`UPDATE ai_accounts_state SET last_used_at = ${at} WHERE account_id = ${id}`.pipe(Effect.asVoid, Effect.mapError(storeFailure('record the selection')))

  const sticky = (thread: string, kind: string) =>
    sql<{ readonly account_id: string }>`SELECT account_id FROM ai_accounts_sticky WHERE thread_id = ${thread} AND kind = ${kind}`.pipe(
      Effect.map(found => found[0]?.account_id ?? null),
      Effect.mapError(storeFailure('read the thread account')),
    )

  const stick = (thread: string, kind: string, account: string) =>
    sql`INSERT INTO ai_accounts_sticky (thread_id, kind, account_id) VALUES (${thread}, ${kind}, ${account})
      ON CONFLICT (thread_id, kind) DO UPDATE SET account_id = excluded.account_id WHERE ai_accounts_sticky.pinned = 0`.pipe(
      Effect.asVoid,
      Effect.mapError(storeFailure('record the thread account')),
      announce(account, 'state'),
    )

  /** The account each of `threads` was last routed to, one row per thread and kind. */
  const routed = (threads: ReadonlyArray<string>) =>
    threads.length === 0
      ? Effect.succeed([])
      : sql<{
          readonly thread_id: string
          readonly account_id: string
        }>`SELECT thread_id, account_id FROM ai_accounts_sticky WHERE ${sql.in('thread_id', threads)}`.pipe(
          Effect.mapError(storeFailure('read the thread accounts')),
        )

  /** Every kind's account `thread` was last routed to, and whether a person chose it. */
  const routedFor = (thread: string) =>
    sql<{
      readonly kind: string
      readonly account_id: string
      readonly pinned: number
    }>`SELECT kind, account_id, pinned FROM ai_accounts_sticky WHERE thread_id = ${thread} ORDER BY kind`.pipe(
      Effect.mapError(storeFailure('read the thread accounts')),
    )

  /** The account a person chose for `thread`'s turns of `kind`, or `null`. */
  const pinnedFor = (thread: string, kind: string) =>
    sql<{ readonly account_id: string }>`SELECT account_id FROM ai_accounts_sticky WHERE thread_id = ${thread} AND kind = ${kind} AND pinned = 1`.pipe(
      Effect.map(rows => rows[0]?.account_id ?? null),
      Effect.mapError(storeFailure('read the thread account')),
    )

  /** Pins `account` for `thread`'s turns of `kind`, or (`account: null`) lets routing choose again. */
  const pin = (thread: string, kind: string, account: string | null) =>
    (account === null
      ? sql`UPDATE ai_accounts_sticky SET pinned = 0 WHERE thread_id = ${thread} AND kind = ${kind}`
      : sql`INSERT INTO ai_accounts_sticky (thread_id, kind, account_id, pinned) VALUES (${thread}, ${kind}, ${account}, 1)
          ON CONFLICT (thread_id, kind) DO UPDATE SET account_id = excluded.account_id, pinned = 1`
    ).pipe(Effect.asVoid, Effect.mapError(storeFailure('record the thread account')), announce(account ?? '', 'state'))

  return {
    changes: options.changed,
    list,
    get,
    insert,
    setEnabled,
    update,
    reorder,
    modelSettings,
    saveModelSettings,
    remove,
    states,
    state,
    saveAuth,
    saveQuota,
    markExhausted,
    touch,
    sticky,
    stick,
    routed,
    routedFor,
    pinnedFor,
    pin,
  }
}

export type Store = ReturnType<typeof makeStore>
