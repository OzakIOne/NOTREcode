import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount, ExternalAccountUnavailable } from '@notrecode/agent-runtime-contracts/accounts'
import { agentExternalCli } from '@notrecode/agent-runtime-contracts/cli'
import { type AccountView, accountsList } from '@notrecode/ai-accounts/contracts'
import { configPlugin } from '@notrecode/config'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { builtin, layerEnvSecrets, loadConfig, makeProjectTrust } from '@notrecode/runtime'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'
import { RuntimeConfig, TrustStore } from '@notrecode/runtime-contracts/services'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { makeGit } from '@notrecode/workspace/git'
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { cloudSessionsBuiltin } from '../src/builtin.ts'
import { cloudAdd, cloudSend, cloudSessions, cloudStop } from '../src/contracts.ts'
import { cloudSessionsPlugin } from '../src/index.ts'

const remote = 'session_01TestClaudeAbc'
const sessionUrl = `https://claude.ai/code/${remote}`
const message = 'Fix the test'

const account = (id: string, enabled = true, state: 'authenticated' | 'unauthenticated' = 'authenticated') =>
  ({
    account: {
      id,
      kind: 'claude',
      displayName: id,
      host: 'local',
      profileDir: null,
      secret: null,
      provider: null,
      priority: 0,
      labels: [],
      allowExtraUsage: false,
      enabled,
      createdAt: 0,
    },
    auth: { account: id, state, method: null, detail: '', checkedAt: 0 },
    quota: null,
    readDueAt: null,
  }) satisfies AccountView

/**
 * `claude` as a script. It records how it was called (argv, never the message), reads the message from stdin, notes the
 * environment it was given and how many files its folder holds, then prints what the test put in `says`. No real CLI,
 * account or provider takes part.
 */
const script = (dir: string) => `#!/bin/sh
echo "$*" >> '${dir}/calls'
cat > '${dir}/stdin'
echo "config=$CLAUDE_CONFIG_DIR api=\${ANTHROPIC_API_KEY-none} token=\${ANTHROPIC_AUTH_TOKEN-none} oauth=\${CLAUDE_CODE_OAUTH_TOKEN-none} files=$(ls -A | wc -l | tr -d ' ')" > '${dir}/seen'
. '${dir}/says'
`

const queued = `echo '{"ok":true,"session_id":"${remote}","url":"${sessionUrl}"}'`

interface AccountState {
  accounts: ReadonlyArray<AccountView>
  lease: string | null
}

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
  const at = (name: string) => path.join(dir, name)
  yield* fs.writeFileString(at('claude'), script(dir))
  yield* fs.chmod(at('claude'), 0o755)
  yield* fs.writeFileString(at('says'), queued)
  yield* fs.writeFileString(at('calls'), '')
  /** What the account plugin would answer now. */
  const now: AccountState = { accounts: [account('claude-1')], lease: 'claude-1' }
  const kernel = yield* Effect.gen(function* () {
    const config = yield* loadConfig({ project: null, homeSettings: new Map() })
    const trust = yield* makeProjectTrust({ home: dir, policy: { default: 'ask', reaskOnChange: true } }).pipe(Effect.provide(Digest.layerWebCrypto))
    return yield* makeKernel([
      configPlugin({ builtins: [builtin(cloudSessionsBuiltin)] }),
      personOnlyPlugin,
      definePlugin({
        id: 'test-accounts',
        version: '0.0.0',
        operations: [workspaceRoot, accountsList, agentExternalAccount, agentExternalCli],
        setup: Effect.succeed([
          contribute(workspaceRoot).impl({ name: 'scratch', run: () => Effect.succeed({ root: dir }) }),
          contribute(accountsList).impl({ name: 'here', run: () => Effect.sync(() => now.accounts) }),
          contribute(agentExternalCli).impl({ name: 'script', match: { keys: ['claude'] }, run: () => Effect.succeed({ binary: at('claude'), args: [] }) }),
          // The lease holds an API key on purpose: the CLI must never see it.
          contribute(agentExternalAccount).impl({
            name: 'here',
            match: { keys: ['claude'] },
            run: () =>
              now.lease === null
                ? Effect.fail(new ExternalAccountUnavailable({ agent: 'claude', message: 'its plan is spent', hint: 'Wait for the reset.' }))
                : Effect.succeed({
                    account: now.lease,
                    environment: { CLAUDE_CONFIG_DIR: `/profiles/${now.lease}`, ANTHROPIC_API_KEY: 'from-the-lease' },
                  }),
          }),
        ]),
      }),
      cloudSessionsPlugin({ expose: false }),
    ]).pipe(Effect.provide(Layer.mergeAll(layerEnvSecrets(), Layer.succeed(RuntimeConfig, config), Layer.succeed(TrustStore, trust))))
  }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: dir } }))))
  const calls = Effect.map(fs.readFileString(at('calls')), text => text.split('\n').filter(line => line !== ''))
  const listed = Effect.map(kernel.invoke(cloudSessions, {}), ({ sessions }) => sessions)

  return { at, fs, now, kernel, calls, listed, dir }
})

const as = (kind: 'agent' | 'human') => withInvocation({ participant: { id: `${kind}-1`, kind }, scope: {}, correlationId: 'test' })
const here = <A, E>(body: Effect.Effect<A, E, Effect.Services<typeof setup> | NodeServices.NodeServices>) =>
  body.pipe(as('human'), Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.provide(NodeServices.layer))

describe('a Claude Code cloud session the person started', () => {
  it.live('is added by its link or its bare id, once: the same session comes back and nothing is held', () =>
    here(
      Effect.gen(function* () {
        const { kernel, listed, calls } = yield* setup
        const first = yield* kernel.invoke(cloudAdd, { session: `${sessionUrl}?from=share` })
        assert.include(first, { provider: 'claude', remote, url: sessionUrl, state: 'unfollowed', account: 'claude-1', turn: 0, canSend: true })
        const again = yield* kernel.invoke(cloudAdd, { session: remote })
        assert.strictEqual(again.id, first.id)
        assert.lengthOf(yield* listed, 1)
        assert.deepStrictEqual(yield* calls, [])
      }),
    ),
  )

  it.live('a text that is not one of the two accepted forms is refused, and the hint shows both', () =>
    here(
      Effect.gen(function* () {
        const { kernel, listed } = yield* setup
        const refusal = yield* Effect.flip(kernel.invoke(cloudAdd, { session: 'https://example.com/code/session_abc' }))
        assert.include(refusal.hint, 'session_')
        assert.include(refusal.hint, 'claude.ai/code/')
        assert.deepStrictEqual(yield* listed, [])
      }),
    ),
  )

  it.live('without an account named, the only enabled Claude account keeps it; with two enabled, the add names them', () =>
    here(
      Effect.gen(function* () {
        const { kernel, now } = yield* setup
        now.accounts = [account('claude-1'), account('claude-2')]
        const several = yield* Effect.flip(kernel.invoke(cloudAdd, { session: remote }))
        assert.include(several.message, 'claude-1, claude-2')
        assert.include(several.hint, '--account')
        now.accounts = [account('claude-1'), account('claude-2', false)]
        const only = yield* kernel.invoke(cloudAdd, { session: remote })
        assert.strictEqual(only.account, 'claude-1')
      }),
    ),
  )

  it.live('a plan without confirm runs nothing, and says the message is queued and the page shows what happens', () =>
    here(
      Effect.gen(function* () {
        const { kernel, calls } = yield* setup
        const { id } = yield* kernel.invoke(cloudAdd, { session: remote })
        const plan = yield* kernel.invoke(cloudSend, { session: id, message })
        assert.isFalse(plan.sent)
        assert.deepStrictEqual(plan.plan.leaves, ['your message, through the official `claude` command'])
        const warnings = plan.plan.warnings.join('\n')
        assert.include(warnings, 'queued')
        assert.include(warnings, 'does not wait')
        assert.include(warnings, "session's page")
        assert.include(plan.plan.next, `notre cloud send ${id}`)
        assert.include(plan.session, { state: 'unfollowed', turn: 0 })
        assert.deepStrictEqual(yield* calls, [])
      }),
    ),
  )

  it.live('a confirmed send: the message only on stdin, no API key in the CLI, an empty folder, and queued, never done', () =>
    here(
      Effect.gen(function* () {
        const { kernel, calls, fs, at } = yield* setup
        const { id } = yield* kernel.invoke(cloudAdd, { session: remote })
        const sent = yield* kernel.invoke(cloudSend, { session: id, message, confirm: true })
        assert.isTrue(sent.sent)
        assert.include(sent.session, { state: 'queued', remote, url: sessionUrl, turn: 1, canSend: true })
        assert.notInclude(sent.session?.next ?? '', 'finished')
        assert.deepStrictEqual(yield* calls, [`-p --cloud ${remote} --output-format json`])
        assert.strictEqual(yield* fs.readFileString(at('stdin')), message)
        assert.strictEqual((yield* fs.readFileString(at('seen'))).trim(), 'config=/profiles/claude-1 api=none token=none oauth=none files=0')
      }),
    ),
  )

  it.live('a queued session takes another message, which goes out as turn two', () =>
    here(
      Effect.gen(function* () {
        const { kernel, calls } = yield* setup
        const { id } = yield* kernel.invoke(cloudAdd, { session: remote })
        yield* kernel.invoke(cloudSend, { session: id, message, confirm: true })
        const again = yield* kernel.invoke(cloudSend, { session: id, message: 'And the next one', confirm: true })
        assert.include(again.session, { state: 'queued', turn: 2 })
        assert.lengthOf(yield* calls, 2)
      }),
    ),
  )

  it.live('the folder it was added with records the repository, and the next step names it for teleport', () =>
    here(
      Effect.gen(function* () {
        const { kernel, fs, at } = yield* setup
        const root = at('clone')
        yield* fs.makeDirectory(root)
        const git = yield* makeGit({ environment: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } })
        const run = (...args: string[]) => git.text(args, { cwd: root })
        yield* run('init', '-b', 'main')
        yield* run('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'initial')
        yield* run('remote', 'add', 'origin', 'https://github.com/example/sample.git')
        const added = yield* kernel.invoke(cloudAdd, { session: remote, path: root })
        assert.deepStrictEqual(added.origin, { host: 'github.com', repository: 'example/sample' })
        assert.include(added.next, 'in a clean checkout of github.com/example/sample, signed in as claude-1')
      }),
    ),
  )

  it.live('stop is refused with the page to stop it on, and nothing is sent', () =>
    here(
      Effect.gen(function* () {
        const { kernel, calls } = yield* setup
        const { id } = yield* kernel.invoke(cloudAdd, { session: remote })
        const refusal = yield* Effect.flip(kernel.invoke(cloudStop, { session: id }))
        assert.include(refusal.hint, `Stop it on the session's page: ${sessionUrl}`)
        assert.deepStrictEqual(yield* calls, [])
      }),
    ),
  )

  it.live('a provider refusal of the message (ok:false) is not sent, and says why', () =>
    here(
      Effect.gen(function* () {
        const { kernel, fs, at } = yield* setup
        yield* fs.writeFileString(at('says'), `echo '{"ok":false,"session_id":"${remote}","error":"Session not found: ${remote}"}'\nexit 1`)
        const { id } = yield* kernel.invoke(cloudAdd, { session: remote })
        const sent = yield* kernel.invoke(cloudSend, { session: id, message, confirm: true })
        assert.include(sent.session, { state: 'not-sent', detail: `Session not found: ${remote}` })
        assert.include(sent.session?.next ?? '', `notre cloud send ${id}`)
      }),
    ),
  )

  it.live('an archived session takes no message: the next step says to start a new one', () =>
    here(
      Effect.gen(function* () {
        const { kernel, fs, at } = yield* setup
        yield* fs.writeFileString(
          at('says'),
          `echo '{"ok":false,"session_id":"${remote}","error":"cloud session ${remote} is archived and cannot accept new messages"}'\nexit 1`,
        )
        const { id } = yield* kernel.invoke(cloudAdd, { session: remote })
        const sent = yield* kernel.invoke(cloudSend, { session: id, message, confirm: true })
        assert.include(sent.session, { state: 'not-sent', canSend: false })
        assert.strictEqual(sent.session?.next, 'archived: start a new session on claude.ai/code and add it')
      }),
    ),
  )

  it.live('a known configuration error on stderr is not sent, with that line as the reason', () =>
    here(
      Effect.gen(function* () {
        const { kernel, fs, at, calls } = yield* setup
        yield* fs.writeFileString(at('says'), `echo "Error: Cloud sessions aren't available with Bedrock." >&2\nexit 1`)
        const { id } = yield* kernel.invoke(cloudAdd, { session: remote })
        const sent = yield* kernel.invoke(cloudSend, { session: id, message, confirm: true })
        assert.include(sent.session, { state: 'not-sent' })
        assert.include(sent.session?.detail ?? '', "Cloud sessions aren't available with Bedrock.")
        assert.lengthOf(yield* calls, 1)
      }),
    ),
  )

  it.live('an unknown failure is unsure, and no other message goes out by itself', () =>
    here(
      Effect.gen(function* () {
        const { kernel, fs, at, calls } = yield* setup
        yield* fs.writeFileString(at('says'), `echo 'Something unexpected happened' >&2\nexit 3`)
        const { id } = yield* kernel.invoke(cloudAdd, { session: remote })
        const sent = yield* kernel.invoke(cloudSend, { session: id, message, confirm: true })
        assert.include(sent.session, { state: 'unsure', canSend: false })
        assert.include(sent.session?.next ?? '', 'Check first')
        const again = yield* Effect.flip(kernel.invoke(cloudSend, { session: id, message: 'again', confirm: true }))
        assert.include(again.message, 'Nothing is sent')
        assert.include(again.hint, 'Check first')
        assert.lengthOf(yield* calls, 1)
      }),
    ),
  )

  it.live('a caller from another installation cannot add; an agent of the owner may add but never sends with confirm', () =>
    here(
      Effect.gen(function* () {
        const { kernel, calls, listed } = yield* setup
        const peer = withInvocation({
          participant: { id: 'peer-1', kind: 'agent', installation: 'peer' },
          scope: {},
          correlationId: 'test',
        })
        const refusal = yield* Effect.flip(kernel.invoke(cloudAdd, { session: remote }).pipe(peer))
        assert.include(refusal.message, 'owner')
        const { id } = yield* kernel.invoke(cloudAdd, { session: remote }).pipe(as('agent'))
        yield* Effect.flip(kernel.invoke(cloudSend, { session: id, message, confirm: true }).pipe(as('agent')))
        assert.deepStrictEqual(yield* calls, [])
        assert.lengthOf(yield* listed, 1)
      }),
    ),
  )

  it.live('another account never runs the message: a turned-off, missing or differently leased account sends nothing', () =>
    here(
      Effect.gen(function* () {
        const { kernel, now, calls, listed } = yield* setup
        const { id } = yield* kernel.invoke(cloudAdd, { session: remote })
        const refused = Effect.flip(kernel.invoke(cloudSend, { session: id, message, confirm: true }))
        now.accounts = [account('claude-1', false), account('claude-2')]
        yield* refused
        now.accounts = [account('claude-2')]
        yield* refused
        now.accounts = [account('claude-1'), account('claude-2')]
        now.lease = 'claude-2'
        yield* refused
        now.lease = null
        yield* refused
        assert.deepStrictEqual(yield* calls, [])
        assert.include((yield* listed)[0], { state: 'unfollowed', turn: 0, account: 'claude-1' })
      }),
    ),
  )
})
