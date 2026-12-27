import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, layer } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant, CallerOwner, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { Effect, Exit, FileSystem, Path, Schema } from 'effect'
import { accountsList } from '../src/contracts.ts'
import { accountsImportFrom } from '../src/import-contracts.ts'
import { accountsKernel, withEnv } from './harness.ts'

/**
 * DSH account metadata is identity and layout only: no key, no token, no `auth.json` content. This suite reads a scratch
 * `accounts.json` and attaches the homes it names through the real ai-accounts store; only `secrets.list` (alias names)
 * is served by this file. Nothing here reads a real credential, starts a CLI or touches a live home.
 */

/** A value no output may contain: the stand-in for a key or a token DSH keeps out of reach. */
const planted = 'sk-planted-accounts-never-shown-8b21'

/** The aliases this installation holds, as `secrets.list` reports them: a name and whether it resolves. */
const heldAliases = ['MISTRAL_IMPORTED', 'DSH_GITHUB_COPILOT_WORK', 'DSH_MISTRAL_CLI', 'DSH_COMMANDCODE_CLI'] as const

const secretsList = defineOperation({
  id: 'secrets.list',
  kind: 'query',
  description: 'Every secret alias this installation holds, names only (this file’s own implementation of the seam).',
  input: Schema.Struct({}),
  output: Schema.Struct({
    secrets: Schema.Array(Schema.Struct({ alias: Schema.String, state: Schema.Literals(['set', 'missing']), store: Schema.NullOr(Schema.String) })),
    problems: Schema.Array(Schema.Struct({ message: Schema.String, hint: Schema.String })),
  }),
})

/** The secrets seam the importer reads alias names from, and the tool registry the exposure lands in. */
const seams = () =>
  definePlugin({
    id: 'demo-seams',
    version: '1.0.0',
    operations: [secretsList, toolsExposed],
    setup: Effect.succeed([
      contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) }),
      contribute(secretsList).impl({
        name: 'demo',
        strength: 'default',
        run: () => Effect.succeed({ secrets: heldAliases.map(alias => ({ alias, state: 'set' as const, store: 'env' })), problems: [] }),
      }),
    ]),
  })

const hex32 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

const row = (fields: Readonly<Record<string, string | boolean>>) => JSON.stringify(fields)

/**
 * One scratch installation: a DSH home whose store carries every row shape DSH writes (two Codex with a direct home and
 * an overlay, a managed private home, a shadow that was never materialized, two Claude, two keyed OpenCode Go, two
 * Copilot, Vibe, two Mistral, Command Code, an unsupported kind, a repeated row, an unusable slug), the homes it names,
 * and planted tokens in every file the importer must not read.
 */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-accounts-' }))
  const dshHome = path.join(root, 'dsh')
  const storeDirectory = path.join(dshHome, 'plugins', 'ai-accounts')
  const managed = path.join(storeDirectory, 'homes', `codex_work_${hex32}`)
  const directories = {
    managed,
    shared: path.join(root, 'codex-shared'),
    overShared: path.join(root, 'codex-shared-two'),
    shadow: path.join(root, 'codex-shadow'),
    claude: path.join(root, 'claude-work'),
    parked: path.join(root, 'claude-parked'),
    opencode: path.join(root, 'opencode-home'),
    copilot: path.join(root, 'copilot-home'),
    vibe: path.join(root, 'vibe-home'),
  }
  for (const directory of Object.values(directories)) yield* fs.makeDirectory(directory, { recursive: true })
  // A materialized Codex home owns a real `auth.json`; a token planted inside one must never be read or echoed.
  for (const directory of [managed, directories.shadow, directories.opencode])
    yield* fs.writeFileString(path.join(directory, 'auth.json'), `{"tokens":{"access_token":"${planted}"}}`)
  yield* fs.makeDirectory(storeDirectory, { recursive: true })
  const storeFile = path.join(storeDirectory, 'accounts.json')
  yield* fs.writeFileString(
    storeFile,
    `{
  "distribution": "sticky",
  "cooldownMs": 300000,
  "shadowRoot": "~/home/.codex-dshx",
  "accounts": [
    ${[
      row({
        instanceId: 'codex_personal',
        kind: 'codex',
        displayName: 'Codex personal',
        enabled: true,
        homePath: directories.shared,
        shadowHomePath: '',
        useExtraUsage: true,
      }),
      row({
        instanceId: 'codex_overlay',
        kind: 'codex',
        displayName: 'Codex work',
        enabled: true,
        homePath: directories.overShared,
        shadowHomePath: directories.shadow,
      }),
      row({ instanceId: `codex_work_${hex32}`, kind: 'codex', displayName: '', enabled: true, homePath: managed, shadowHomePath: managed }),
      row({
        instanceId: 'codex_ghost',
        kind: 'codex',
        displayName: 'Codex lost',
        enabled: true,
        homePath: directories.overShared,
        shadowHomePath: path.join(root, 'codex-not-there'),
      }),
      row({ instanceId: 'claude_team_a', kind: 'claude', displayName: 'Claude Team (a)', enabled: true, homePath: directories.claude }),
      row({ instanceId: 'claude_team_b', kind: 'claude', displayName: 'Claude Team (b)', enabled: true, homePath: '' }),
      row({ instanceId: 'claude_parked', kind: 'claude', displayName: 'Claude parked', enabled: false, homePath: directories.parked }),
      row({ instanceId: 'go_unmapped', kind: 'opencode-go', displayName: 'Go one', enabled: true, apiKeyEnv: 'OPENCODE_GO_ONE', authSource: 'cli' }),
      row({ instanceId: 'go_mapped', kind: 'opencode-go', displayName: 'Go two', enabled: true, apiKeyEnv: 'OPENCODE_GO_TWO' }),
      row({ instanceId: 'copilot_oauth', kind: 'github-copilot', displayName: 'Copilot', enabled: true }),
      row({ instanceId: 'copilot_home', kind: 'github-copilot', displayName: 'Copilot (work)', enabled: true }),
      row({ instanceId: 'vibe_desk', kind: 'vibe', displayName: 'Vibe', enabled: true, homePath: directories.vibe, bridge: 'acp' }),
      row({ instanceId: 'mistral_unset', kind: 'mistral', displayName: 'Mistral', enabled: true, apiKeyEnv: 'MISTRAL_API_KEY', apiKey: planted }),
      row({ instanceId: 'mistral_bound', kind: 'mistral', displayName: 'Mistral (work)', enabled: true, apiKeyEnv: 'MISTRAL_API_KEY_TWO', apiKey: planted }),
      row({
        instanceId: 'commandcode_key',
        kind: 'commandcode',
        displayName: 'Command Code',
        enabled: true,
        apiKeyEnv: 'COMMANDCODE_KEY',
        authSource: 'reference',
      }),
      row({ instanceId: 'cursor_row', kind: 'cursor', displayName: 'Cursor', enabled: true }),
      row({ instanceId: 'codex_personal', kind: 'codex', displayName: 'Codex personal again', enabled: true, homePath: directories.shared }),
      row({ instanceId: 'not a slug', kind: 'claude', displayName: 'Odd', enabled: true, homePath: '' }),
    ].join(',\n    ')}
  ]
}
`,
  )
  const { kernel } = yield* accountsKernel({ plugins: [seams()] })

  return { root, dshHome, storeFile, kernel } as const
})

/** The failure an encoded call ended with, as its cause reads; `success` when it went through. */
const failureOf = (exit: Exit.Exit<unknown, unknown>) => (Exit.isSuccess(exit) ? 'success' : JSON.stringify(Exit.isFailure(exit) ? exit.cause : {}))

/** The first row of each DSH slug: the store's duplicate row is a later entry, and the test reads the first. */
const byInstance = <Row extends { readonly sourceId: string }>(rows: ReadonlyArray<Row>) => {
  const found = new Map<string, Row>()
  for (const row of rows) if (!found.has(row.sourceId)) found.set(row.sourceId, row)
  return found
}

const ExposedEntry = Schema.Struct({
  _tag: Schema.String,
  operation: Schema.optionalKey(Schema.String),
  cli: Schema.optionalKey(
    Schema.Struct({
      path: Schema.optionalKey(Schema.Array(Schema.String)),
      positional: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
})

const listedAccounts = (kernel: KernelShape) => kernel.invoke(accountsList, {})

describe('accounts.importFrom dsh: DSH account metadata, imported onto the official CLI homes', () =>
  // One platform for the whole block: the store is read, the homes are checked, and the kernel's plugins start under it.
  layer(NodeServices.layer)(it => {
    it.effect('a preview reads only the store: each row mapped, skipped or reserved, with the recovery, and nothing written', () =>
      Effect.gen(function* () {
        const { kernel, dshHome, storeFile } = yield* fixture
        const preview = yield* kernel.invoke(accountsImportFrom, { source: 'dsh', from: dshHome })
        assert.isFalse(preview.applied)
        assert.strictEqual(preview.source, storeFile)
        const byId = byInstance(preview.rows)
        // Codex: the shared home used directly, the materialized shadow, and the DSH-managed private home.
        assert.deepInclude(byId.get('codex_personal'), { action: 'home', kind: 'codex', enabled: true, imported: false })
        assert.include(byId.get('codex_personal')?.target ?? '', 'codex-shared')
        assert.include(byId.get('codex_overlay')?.target ?? '', 'codex-shadow')
        assert.include(byId.get(`codex_work_${hex32}`)?.target ?? '', `codex_work_${hex32}`)
        // A shadow home DSH never materialized is not reusable: the row says what to do instead.
        assert.strictEqual(byId.get('codex_ghost')?.action, 'skipped')
        assert.include(byId.get('codex_ghost')?.reason ?? '', 'shadow')
        assert.include(byId.get('codex_ghost')?.hint ?? '', 'codex login')
        // Claude and Vibe map to their own homes; empty in DSH means the CLI's default, which is never guessed.
        assert.deepInclude(byId.get('claude_team_a'), { action: 'home', kind: 'claude' })
        assert.strictEqual(byId.get('claude_parked')?.enabled, false)
        assert.strictEqual(byId.get('claude_team_b')?.action, 'skipped')
        assert.include(byId.get('claude_team_b')?.hint ?? '', 'notre accounts add')
        assert.deepInclude(byId.get('vibe_desk'), { action: 'home', kind: 'vibe' })
        // OpenCode and Copilot homes are attached only when the owner names one: a Go subscription is not an API key.
        assert.strictEqual(byId.get('go_unmapped')?.action, 'skipped')
        assert.include(byId.get('go_unmapped')?.reason ?? '', 'opencode')
        assert.strictEqual(byId.get('copilot_oauth')?.action, 'skipped')
        assert.include(byId.get('copilot_oauth')?.hint ?? '', 'copilot')
        // A keyed row binds an existing secret alias or nothing: the DSH key is never resolved.
        assert.strictEqual(byId.get('mistral_unset')?.action, 'skipped')
        assert.include(byId.get('mistral_unset')?.reason ?? '', 'MISTRAL_API_KEY')
        assert.include(byId.get('commandcode_key')?.reason ?? '', 'COMMANDCODE_KEY')
        // An unsupported kind and a repeated row are reported, never overwritten.
        assert.strictEqual(byId.get('cursor_row')?.action, 'skipped')
        assert.include(byId.get('cursor_row')?.reason ?? '', 'cursor')
        // A default id is `<provider>-<label slug>` from the row's name, not the route it came from.
        assert.strictEqual(byId.get('claude_team_a')?.account, 'claude-team-a')
        assert.strictEqual(byId.get('not a slug')?.account, 'claude-odd')
        assert.strictEqual(byId.get('codex_personal')?.displayName, 'Codex personal')
        assert.strictEqual(preview.counts.home, 6)
        assert.strictEqual(preview.counts.imported, 0)
        assert.include(JSON.stringify(preview), 'notre accounts import-from dsh --apply')
        assert.notInclude(JSON.stringify(preview), planted)
        // A preview writes nothing.
        assert.deepStrictEqual(yield* listedAccounts(kernel), [])
      }),
    )

    it.effect('apply attaches each home through accounts.add with its absolute profile dir, and a second apply changes nothing', () =>
      Effect.gen(function* () {
        const { kernel, dshHome } = yield* fixture
        const applied = yield* kernel.invoke(accountsImportFrom, {
          source: 'dsh',
          from: dshHome,
          apply: true,
          secrets: { mistral_bound: 'secret:MISTRAL_IMPORTED' },
        })
        assert.isTrue(applied.applied)
        const byId = byInstance(applied.rows)
        assert.isTrue(byId.get('codex_personal')?.imported)
        assert.strictEqual(byId.get('codex_personal')?.account, 'codex-personal')
        assert.strictEqual(byId.get('claude_team_a')?.account, 'claude-team-a')
        assert.strictEqual(applied.counts.imported, applied.counts.home + applied.counts.secret)
        assert.strictEqual(applied.counts.secret, 1)
        const accounts = new Map((yield* listedAccounts(kernel)).map(each => [each.account.id, each.account]))
        assert.strictEqual(accounts.size, applied.counts.imported)
        // Every attached account names an existing absolute home: adopted, so the CLI keeps it.
        for (const account of accounts.values()) {
          if (account.kind === 'api') continue
          assert.match(account.profileDir ?? '', /^\//u)
        }
        assert.deepInclude(accounts.get('codex-personal'), { kind: 'codex', host: 'local', enabled: true, allowExtraUsage: true })
        assert.strictEqual(accounts.get('claude-parked')?.enabled, false)
        assert.deepInclude(accounts.get('mistral-work'), { kind: 'api', provider: 'mistral', secret: 'secret:MISTRAL_IMPORTED' })
        assert.notInclude(JSON.stringify(applied), planted)
        // The same store applied again: the same ids and directories, and no second copy of any account.
        const again = yield* kernel.invoke(accountsImportFrom, {
          source: 'dsh',
          from: dshHome,
          apply: true,
          secrets: { mistral_bound: 'secret:MISTRAL_IMPORTED' },
        })
        assert.strictEqual(again.counts.imported, 0)
        const after = yield* listedAccounts(kernel)
        assert.deepStrictEqual(after.map(each => each.account.id).sort(), [...accounts.keys()].sort())
        assert.deepStrictEqual(
          after.map(each => each.account.profileDir),
          [...accounts.values()].map(each => each.profileDir),
        )
        assert.include(JSON.stringify(again), 'already')
      }),
    )

    it.effect('an explicit Go or Copilot home mapping attaches distinct profiles without reading their contents', () =>
      Effect.gen(function* () {
        const { kernel, dshHome, root } = yield* fixture
        const mapped = yield* kernel.invoke(accountsImportFrom, {
          source: 'dsh',
          from: dshHome,
          apply: true,
          homes: { go_mapped: `${root}/opencode-home`, copilot_home: `${root}/copilot-home` },
          secrets: { mistral_bound: 'secret:MISTRAL_IMPORTED' },
        })
        const byId = byInstance(mapped.rows)
        assert.deepInclude(byId.get('go_mapped'), { action: 'home', kind: 'opencode', imported: true, target: `${root}/opencode-home` })
        assert.deepInclude(byId.get('copilot_home'), { action: 'home', kind: 'copilot', imported: true, target: `${root}/copilot-home` })
        assert.notStrictEqual(byId.get('go_mapped')?.account, byId.get('copilot_home')?.account)
        assert.deepInclude(byId.get('mistral_bound'), { action: 'secret', kind: 'api', imported: true, target: 'secret:MISTRAL_IMPORTED' })
        assert.notInclude(JSON.stringify(mapped), planted)
        // A mapping no existing directory or alias backs is reported, not trusted.
        const unknown = yield* kernel.invoke(accountsImportFrom, {
          source: 'dsh',
          from: dshHome,
          homes: { go_unmapped: `${root}/no-such-home` },
          secrets: { commandcode_key: 'secret:NOT_SET' },
        })
        const other = byInstance(unknown.rows)
        assert.strictEqual(other.get('go_unmapped')?.action, 'skipped')
        assert.include(other.get('go_unmapped')?.reason ?? '', 'no-such-home')
        assert.strictEqual(other.get('commandcode_key')?.action, 'skipped')
        assert.include(other.get('commandcode_key')?.reason ?? '', 'NOT_SET')
      }),
    )

    it.effect('a home an account already holds is that account: the row adopts it under its id, and a taken id is reported', () =>
      Effect.gen(function* () {
        const { kernel, dshHome, root } = yield* fixture
        yield* kernel.invokeEncoded('accounts.add', { id: 'claude-team-a', kind: 'claude', profileDir: `${root}/claude-work` })
        yield* kernel.invokeEncoded('accounts.add', { id: 'someone-else', kind: 'codex', profileDir: `${root}/codex-shadow` })
        yield* kernel.invokeEncoded('accounts.add', { id: 'claude-parked', kind: 'codex', profileDir: `${root}/codex-shared` })
        const preview = yield* kernel.invoke(accountsImportFrom, { source: 'dsh', from: dshHome, apply: true })
        const byId = byInstance(preview.rows)
        // One CLI home is one account, whatever id DSH or detection gave it: the row reads as that account, no second id.
        assert.deepInclude(byId.get('claude_team_a'), { action: 'skipped', account: 'claude-team-a', imported: false })
        assert.include(byId.get('claude_team_a')?.reason ?? '', 'already here as claude-team-a')
        assert.deepInclude(byId.get('codex_overlay'), { action: 'skipped', account: 'someone-else', imported: false })
        // An id another account holds on another home is still reported, never overwritten.
        assert.strictEqual(byId.get('claude_parked')?.action, 'conflict')
        assert.include(byId.get('claude_parked')?.reason ?? '', 'claude-parked')
        // The id above, plus this store's own duplicate row.
        assert.strictEqual(preview.counts.conflict, 2)
        const after = new Map((yield* listedAccounts(kernel)).map(each => [each.account.id, each.account]))
        assert.strictEqual(after.get('claude-team-a')?.profileDir, `${root}/claude-work`)
        assert.strictEqual(after.get('someone-else')?.profileDir, `${root}/codex-shadow`)
        assert.strictEqual(after.get('claude-parked')?.kind, 'codex')
        const homes = [...after.values()].flatMap(each => (each.profileDir === null ? [] : [each.profileDir]))
        assert.strictEqual(new Set(homes).size, homes.length)
      }),
    )

    it.effect('removing an imported account keeps the official home it was attached to', () =>
      Effect.gen(function* () {
        const { kernel, dshHome, root } = yield* fixture
        yield* kernel.invoke(accountsImportFrom, { source: 'dsh', from: dshHome, apply: true })
        const removed = yield* kernel.invokeEncoded('accounts.remove', { account: 'codex-personal', confirm: true, deleteProfile: true })
        assert.deepStrictEqual(removed, { account: 'codex-personal', profileDeleted: false })
        const fs = yield* FileSystem.FileSystem
        assert.isTrue(yield* fs.exists(`${root}/codex-shared`))
        assert.isTrue(yield* fs.exists(`${root}/codex-shadow`))
      }),
    )

    it.effect('only a person at this installation may read the store or attach a home', () =>
      Effect.gen(function* () {
        const { kernel, dshHome } = yield* fixture
        const refused = yield* Effect.exit(
          kernel
            .invoke(accountsImportFrom, { source: 'dsh', from: dshHome, apply: true })
            .pipe(withInvocation({ participant: { id: 'agent-1', kind: 'agent' }, scope: {}, correlationId: 'agent-1' })),
        )
        const text = failureOf(refused)
        assert.notStrictEqual(text, 'success')
        assert.include(text, 'AccountsImportFailed')
        assert.include(text, 'person')
        // The refusal lands before the store is read and before any account changes.
        assert.notInclude(text, planted)
        assert.deepStrictEqual(yield* listedAccounts(kernel), [])
        const relayed = yield* Effect.exit(
          kernel
            .invoke(accountsImportFrom, { source: 'dsh', from: dshHome })
            .pipe(
              withInvocation({ participant: { id: 'bob', kind: 'human', onBehalfOf: { id: 'alice', kind: 'human' } }, scope: {}, correlationId: 'relayed' }),
              Effect.provideService(CallerGrant, new Set(['accounts.importFrom'])),
            ),
        )
        assert.include(failureOf(relayed), 'only a person at this installation may import DSH accounts')
        // A person at this installation is served.
        const asHuman = yield* kernel
          .invoke(accountsImportFrom, { source: 'dsh', from: dshHome })
          .pipe(withInvocation({ participant: { id: 'local', kind: 'human' }, scope: {}, correlationId: 'person' }))
        assert.isFalse(asHuman.applied)
        // The owner's own browser session speaks for whichever participant the installation names, not only `local`.
        const owner = { participant: { id: 'web-dev', kind: 'human' as const }, scope: {}, correlationId: 'owner' }
        const asOwner = yield* kernel
          .invoke(accountsImportFrom, { source: 'dsh', from: dshHome })
          .pipe(withInvocation(owner), Effect.provideService(CallerOwner, true))
        assert.isFalse(asOwner.applied)
        // A person's credential the server granted this owner-only operation (the admin group) is served; one granted
        // other operations only (a paired device, a guest) is refused, as is an agent whatever its grant.
        const granted = yield* kernel
          .invoke(accountsImportFrom, { source: 'dsh', from: dshHome })
          .pipe(withInvocation(owner), Effect.provideService(CallerGrant, new Set(['accounts.importFrom'])))
        assert.isFalse(granted.applied)
        const paired = yield* Effect.exit(
          kernel
            .invoke(accountsImportFrom, { source: 'dsh', from: dshHome })
            .pipe(withInvocation(owner), Effect.provideService(CallerGrant, new Set(['accounts.list']))),
        )
        assert.include(failureOf(paired), 'AccountsImportFailed')
        const grantedAgent = yield* Effect.exit(
          kernel
            .invoke(accountsImportFrom, { source: 'dsh', from: dshHome })
            .pipe(
              withInvocation({ participant: { id: 'agent-1', kind: 'agent' }, scope: {}, correlationId: 'agent-1' }),
              Effect.provideService(CallerGrant, new Set(['accounts.importFrom'])),
            ),
        )
        assert.include(failureOf(grantedAgent), 'AccountsImportFailed')
        assert.strictEqual(asHuman.rows.length, 18)
      }),
    )

    it.effect('a home DSH wrote as `~/…` is the same home under $HOME, as DSH expands it; `~user/…` is never guessed', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-tilde-' }))
        yield* fs.makeDirectory(`${root}/.claude`, { recursive: true })
        yield* fs.makeDirectory(`${root}/dsh/plugins/ai-accounts`, { recursive: true })
        yield* fs.writeFileString(
          `${root}/dsh/plugins/ai-accounts/accounts.json`,
          `{"accounts":[${[
            row({ instanceId: 'claude_work', kind: 'claude', displayName: 'ClaudeWork', enabled: true, homePath: '~/.claude' }),
            row({ instanceId: 'claude_other', kind: 'claude', displayName: 'Other', enabled: true, homePath: '~someone/.claude' }),
          ].join(',')}]}`,
        )
        const { kernel } = yield* accountsKernel({ plugins: [seams()] })
        const applied = yield* kernel.invoke(accountsImportFrom, { source: 'dsh', from: `${root}/dsh`, apply: true }).pipe(withEnv({ HOME: root }))
        const byId = byInstance(applied.rows)
        assert.deepInclude(byId.get('claude_work'), { action: 'home', kind: 'claude', account: 'claude-work', target: `${root}/.claude`, imported: true })
        assert.strictEqual(byId.get('claude_other')?.action, 'skipped')
      }),
    )

    it.effect('a keyed DSH row whose key name this installation can resolve becomes an API-key account, on or off as in DSH', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-keyed-' }))
        yield* fs.makeDirectory(`${root}/dsh/plugins/ai-accounts`, { recursive: true })
        yield* fs.writeFileString(
          `${root}/dsh/plugins/ai-accounts/accounts.json`,
          `{"accounts":[${[
            row({ instanceId: 'opencode-go_work', kind: 'opencode-go', displayName: 'OpenCode Go Work', enabled: false, apiKeyEnv: 'MISTRAL_IMPORTED' }),
            row({ instanceId: 'mistral_work', kind: 'mistral', displayName: 'Mistral', enabled: true, apiKeyEnv: 'MISTRAL_IMPORTED' }),
            row({ instanceId: 'opencode-go-mine', kind: 'opencode-go', displayName: 'OpenCode Go Mine', enabled: true, apiKeyEnv: 'NOT_HELD_ANYWHERE' }),
          ].join(',')}]}`,
        )
        const { kernel } = yield* accountsKernel({ plugins: [seams()] })
        const applied = yield* kernel.invoke(accountsImportFrom, { source: 'dsh', from: `${root}/dsh`, apply: true })
        const byId = byInstance(applied.rows)
        assert.deepInclude(byId.get('opencode-go_work'), { action: 'secret', kind: 'api', target: 'secret:MISTRAL_IMPORTED', imported: true })
        assert.deepInclude(byId.get('mistral_work'), { action: 'secret', kind: 'api', target: 'secret:MISTRAL_IMPORTED', imported: true })
        assert.strictEqual(byId.get('opencode-go-mine')?.action, 'skipped')
        assert.include(byId.get('opencode-go-mine')?.hint ?? '', 'notre secrets set NOT_HELD_ANYWHERE')
        const accounts = new Map((yield* listedAccounts(kernel)).map(each => [each.account.id, each.account]))
        assert.deepInclude(accounts.get('opencode-go-work'), { kind: 'api', provider: 'opencode-go', secret: 'secret:MISTRAL_IMPORTED', enabled: false })
        assert.deepInclude(accounts.get('mistral'), { kind: 'api', provider: 'mistral', enabled: true })
      }),
    )

    it.effect('`only` creates the rows a person ticked and leaves every other importable row a preview', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-only-' }))
        yield* fs.makeDirectory(`${root}/dsh/plugins/ai-accounts`, { recursive: true })
        yield* fs.writeFileString(
          `${root}/dsh/plugins/ai-accounts/accounts.json`,
          `{"accounts":[${[
            row({ instanceId: 'mistral_work', kind: 'mistral', displayName: 'Mistral', enabled: true, apiKeyEnv: 'MISTRAL_IMPORTED' }),
            row({ instanceId: 'mistral_other', kind: 'mistral', displayName: 'Mistral two', enabled: true, apiKeyEnv: 'MISTRAL_IMPORTED' }),
          ].join(',')}]}`,
        )
        const { kernel } = yield* accountsKernel({ plugins: [seams()] })
        const applied = yield* kernel.invoke(accountsImportFrom, { source: 'dsh', from: `${root}/dsh`, apply: true, only: ['mistral_other'] })
        const byId = byInstance(applied.rows)
        assert.deepInclude(byId.get('mistral_other'), { action: 'secret', imported: true })
        assert.deepInclude(byId.get('mistral_work'), { action: 'secret', imported: false })
        assert.strictEqual(applied.counts.imported, 1)
        const ids = (yield* listedAccounts(kernel)).map(each => each.account.id)
        assert.include(ids, 'mistral-two')
        assert.notInclude(ids, 'mistral')
      }),
    )

    it.effect('a Copilot, Mistral or Command Code row whose DSH key resolves here is imported on secret:DSH_<ROW>', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-rowkeys-' }))
        yield* fs.makeDirectory(`${root}/dsh/plugins/ai-accounts`, { recursive: true })
        yield* fs.writeFileString(
          `${root}/dsh/plugins/ai-accounts/accounts.json`,
          `{"accounts":[${[
            row({ instanceId: 'github-copilot_work', kind: 'github-copilot', displayName: 'GitHub Copilot 1', enabled: true }),
            row({ instanceId: 'mistral_cli', kind: 'mistral', displayName: 'Mistral 1', enabled: true, apiKeyEnv: '', authSource: 'cli' }),
            row({ instanceId: 'commandcode_cli', kind: 'commandcode', displayName: 'Command Code 1', enabled: false, apiKeyEnv: '' }),
            row({ instanceId: 'github-copilot_other', kind: 'github-copilot', displayName: 'No grant', enabled: true }),
          ].join(',')}]}`,
        )
        const { kernel, profilesRoot } = yield* accountsKernel({ plugins: [seams()] })
        const applied = yield* kernel.invoke(accountsImportFrom, { source: 'dsh', from: `${root}/dsh`, apply: true })
        const byId = byInstance(applied.rows)
        assert.deepInclude(byId.get('github-copilot_work'), { action: 'secret', kind: 'copilot', target: 'secret:DSH_GITHUB_COPILOT_WORK', imported: true })
        assert.deepInclude(byId.get('mistral_cli'), { action: 'secret', kind: 'api', target: 'secret:DSH_MISTRAL_CLI', imported: true })
        assert.deepInclude(byId.get('commandcode_cli'), { action: 'secret', kind: 'api', target: 'secret:DSH_COMMANDCODE_CLI', imported: true })
        assert.strictEqual(byId.get('github-copilot_other')?.action, 'skipped')
        const accounts = new Map((yield* listedAccounts(kernel)).map(each => [each.account.id, each.account]))
        assert.deepInclude(accounts.get('copilot-1'), {
          kind: 'copilot',
          secret: 'secret:DSH_GITHUB_COPILOT_WORK',
          profileDir: `${profilesRoot}/copilot/copilot-1`,
        })
        assert.deepInclude(accounts.get('mistral-1'), { kind: 'api', provider: 'mistral', secret: 'secret:DSH_MISTRAL_CLI' })
        assert.deepInclude(accounts.get('commandcode-1'), { kind: 'api', provider: 'commandcode', enabled: false })
      }),
    )

    it.effect('the import is one exposed tool: the agent tool, the MCP tool and `notre accounts import-from dsh`', () =>
      Effect.gen(function* () {
        const { kernel } = yield* fixture
        const exposed = yield* Schema.decodeUnknownEffect(Schema.Array(ExposedEntry))(yield* kernel.invokeEncoded('tools.exposed', {}))
        const entry = exposed.find(each => each.operation === 'accounts.importFrom')
        assert.strictEqual(entry?._tag, 'Tool')
        assert.deepStrictEqual(entry?.cli?.positional, ['source'])
      }),
    )
  }))
