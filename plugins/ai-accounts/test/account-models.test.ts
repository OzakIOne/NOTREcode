import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Effect, FileSystem, Path } from 'effect'
import { accountsAdd, accountsDisable, accountsEnable, accountsModels } from '../src/contracts.ts'
import type { AiAccountsOptions } from '../src/plugin.ts'
import { accountsKernel } from './harness.ts'

/**
 * A stand-in for `opencode models --standalone`: it answers from a catalogue keyed by the profile's XDG config home, so a
 * correct answer proves the command ran inside the account's own profile. No `node:` import: it only reads `process`.
 */
const fixture = `
const argv = process.argv.slice(2)
const flag = name => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
const catalogue = JSON.parse(flag('--catalogue') ?? '{}')
const home = (process.env.XDG_CONFIG_HOME ?? 'none').replace(/\\/config$/, '')
const entry = catalogue[home] ?? {}
if (entry.stderr !== undefined) process.stderr.write(entry.stderr + '\\n')
if (entry.exitCode !== undefined) process.exitCode = entry.exitCode
for (const line of entry.models ?? []) process.stdout.write(line + '\\n')
`

/** What one profile's `opencode models --standalone` prints: lines, and how it exits when the listing is unavailable. */
interface Listing {
  readonly models?: ReadonlyArray<string>
  readonly exitCode?: number
  readonly stderr?: string
}

/** Every kind but OpenCode points at a binary that does not exist: no test starts a real subscription CLI. */
const missing = (opencode: { readonly binary: string; readonly args: ReadonlyArray<string> }): NonNullable<AiAccountsOptions['cli']> => ({
  claude: { binary: '/nonexistent/claude' },
  codex: { binary: '/nonexistent/codex' },
  opencode,
  copilot: { binary: '/nonexistent/copilot' },
  vibe: { binary: '/nonexistent/vibe' },
})

/**
 * The fixture process, answering per profile directory. It is written next to the scratch database, so it is a real
 * process whose output differs per home, exactly like the official CLI's.
 */
const opencodeFixture = (root: string, listings: Readonly<Record<string, Listing>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const script = path.join(root, 'fake-opencode.mjs')
    yield* fs.writeFileString(script, fixture)

    return missing({ binary: process.execPath, args: [script, '--catalogue', JSON.stringify(listings)] })
  })

describe('accounts.models', () => {
  it.effect('lists only the named profile’s model identifiers, from that profile’s own home', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-opencode-models-' })
      const work = path.join(root, 'work')
      const personal = path.join(root, 'personal')
      yield* Effect.forEach([work, personal], directory => fs.makeDirectory(directory, { recursive: true }), { discard: true })
      const cli = yield* opencodeFixture(root, {
        [work]: {
          models: [
            'opencode-go/zeta-1',
            'opencode/alpha-free',
            'opencode-go/zeta-1',
            // Not a model identifier: a JSON payload, a heading, a provider in the wrong case, a blank line.
            '{"id":"leaked","token":"sk-never-print"}',
            'Available models:',
            'OpenCode/Beta-free',
            '',
          ],
        },
        [personal]: { models: ['opencode/other-free'] },
      })
      const { kernel } = yield* accountsKernel({ accounts: { cli } })
      yield* kernel.invoke(accountsAdd, { id: 'work', kind: 'opencode', displayName: 'OpenCode (work)', profileDir: work })
      yield* kernel.invoke(accountsAdd, { id: 'personal', kind: 'opencode', displayName: 'OpenCode (personal)', profileDir: personal })

      const models = yield* kernel.invoke(accountsModels, { account: 'work' })
      // Sorted, unique, and only what `work` is entitled to: the other profile's catalogue never leaks in.
      assert.deepStrictEqual(models, [
        { id: 'opencode-go/zeta-1', agent: 'opencode' },
        { id: 'opencode/alpha-free', agent: 'opencode' },
      ])
      assert.notInclude(JSON.stringify(models), work)
      assert.notInclude(JSON.stringify(models), 'sk-never-print')
      assert.deepStrictEqual(yield* kernel.invoke(accountsModels, { account: 'personal' }), [{ id: 'opencode/other-free', agent: 'opencode' }])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('offers the picker catalogue for Codex and Claude without starting their CLIs', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({
        accounts: { cli: { claude: { binary: '/nonexistent/claude', models: ['sonnet'] }, codex: { binary: '/nonexistent/codex', models: ['custom-codex'] } } },
      })
      yield* kernel.invoke(accountsAdd, { id: 'work', kind: 'claude' })
      yield* kernel.invoke(accountsAdd, { id: 'other', kind: 'codex' })
      assert.deepStrictEqual(yield* kernel.invoke(accountsModels, { account: 'work' }), [{ id: 'sonnet', agent: 'claude-code' }])
      assert.deepStrictEqual(yield* kernel.invoke(accountsModels, { account: 'other' }), [{ id: 'custom-codex', agent: 'codex' }])
    }),
  )

  it.effect('refuses an absent, a disabled and an unsupported account before starting its CLI', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-opencode-models-' })
      const profile = path.join(root, 'opencode-off')
      yield* fs.makeDirectory(profile, { recursive: true })
      // The configured binary does not exist: a read that starts a process fails with AccountCliFailure instead, which is
      // how these tests prove the refusal happened before any process was spawned.
      const cli = missing({ binary: '/nonexistent/opencode', args: [] })
      const { kernel } = yield* accountsKernel({ accounts: { cli } })
      yield* kernel.invoke(accountsAdd, { id: 'off', kind: 'opencode', profileDir: profile })
      yield* kernel.invoke(accountsDisable, { account: 'off' })
      yield* kernel.invoke(accountsAdd, { id: 'vibe-1', kind: 'vibe' })

      const absent = yield* Effect.flip(kernel.invoke(accountsModels, { account: 'nobody' }))
      assert.strictEqual(absent._tag, 'AccountNotFound')
      const disabled = yield* Effect.flip(kernel.invoke(accountsModels, { account: 'off' }))
      assert.strictEqual(disabled._tag, 'InvalidAccount')
      assert.match(disabled._tag === 'InvalidAccount' ? disabled.hint : '', /notre accounts enable off/)
      const notOpencode = yield* Effect.flip(kernel.invoke(accountsModels, { account: 'vibe-1' }))
      assert.strictEqual(notOpencode._tag, 'InvalidAccount')
      assert.match(notOpencode._tag === 'InvalidAccount' ? notOpencode.hint : '', /opencode/)
      // Enabled again, the same account reaches the CLI: the refusals above never did (the configured binary is missing).
      yield* kernel.invoke(accountsEnable, { account: 'off' })
      assert.strictEqual((yield* Effect.flip(kernel.invoke(accountsModels, { account: 'off' })))._tag, 'AccountCliFailure')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('lets the person at this machine and a caller granted accounts.models read it, and denies an agent or a guest', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-opencode-models-' })
      const profile = path.join(root, 'work')
      yield* fs.makeDirectory(profile, { recursive: true })
      const cli = yield* opencodeFixture(root, { [profile]: { models: ['opencode-go/zeta-1'] } })
      const { kernel } = yield* accountsKernel({ accounts: { cli } })
      yield* kernel.invoke(accountsAdd, { id: 'work', kind: 'opencode', profileDir: profile })

      const agent = yield* Effect.flip(
        kernel
          .invoke(accountsModels, { account: 'work' })
          .pipe(Effect.provideService(CurrentInvocation, { participant: { id: 'agent-1', kind: 'agent' }, scope: {}, correlationId: 't1' })),
      )
      assert.strictEqual(agent._tag, 'OperationDenied')
      assert.match(agent._tag === 'OperationDenied' ? agent.reason : '', /accounts\.models/)

      const relayed = yield* Effect.flip(
        kernel.invoke(accountsModels, { account: 'work' }).pipe(
          Effect.provideService(CurrentInvocation, {
            participant: { id: 'bob', kind: 'human', onBehalfOf: { id: 'alice', kind: 'human' } },
            scope: {},
            correlationId: 'relayed',
          }),
        ),
      )
      assert.strictEqual(relayed._tag, 'OperationDenied')

      const guest = yield* Effect.flip(
        kernel.invoke(accountsModels, { account: 'work' }).pipe(Effect.provideService(CallerGrant, new Set(['accounts.status']))),
      )
      assert.strictEqual(guest._tag, 'OperationDenied')

      const granted = yield* kernel.invoke(accountsModels, { account: 'work' }).pipe(Effect.provideService(CallerGrant, new Set(['accounts.models'])))
      assert.deepStrictEqual(granted, [{ id: 'opencode-go/zeta-1', agent: 'opencode' }])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('treats a listing it cannot read as a refusal, never an empty catalogue', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-opencode-models-' })
      const signedOut = path.join(root, 'signed-out')
      const silent = path.join(root, 'silent')
      yield* Effect.forEach([signedOut, silent], directory => fs.makeDirectory(directory, { recursive: true }), { discard: true })
      const cli = yield* opencodeFixture(root, {
        [signedOut]: { models: [], exitCode: 1, stderr: 'Error: not signed in' },
        [silent]: { models: ['Available models:', '{"id":"x"}'], exitCode: 0 },
      })
      const { kernel } = yield* accountsKernel({ accounts: { cli } })
      yield* kernel.invoke(accountsAdd, { id: 'signed-out', kind: 'opencode', profileDir: signedOut })
      yield* kernel.invoke(accountsAdd, { id: 'silent', kind: 'opencode', profileDir: silent })

      for (const account of ['signed-out', 'silent']) {
        const refused = yield* Effect.flip(kernel.invoke(accountsModels, { account }))
        assert.strictEqual(refused._tag, 'AccountCliFailure', account)
        if (refused._tag !== 'AccountCliFailure') continue
        assert.match(refused.hint, /models --standalone/, account)
        // The CLI's own stderr is never echoed into a reply that names an account.
        assert.notInclude(refused.message, 'not signed in')
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
