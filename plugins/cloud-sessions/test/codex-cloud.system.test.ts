import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount, ExternalAccountUnavailable } from '@notrecode/agent-runtime-contracts/accounts'
import { agentExternalCli } from '@notrecode/agent-runtime-contracts/cli'
import { type AccountView, accountsList } from '@notrecode/ai-accounts/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { makeGit } from '@notrecode/workspace/git'
import { configPlugin } from '@notrecode/config'
import { builtin, layerEnvSecrets, loadConfig, makeProjectTrust } from '@notrecode/runtime'
import { RuntimeConfig, TrustStore } from '@notrecode/runtime-contracts/services'
import * as Digest from 'effect/crypto/Digest'
import { cloudSessionsBuiltin } from '../src/builtin.ts'
import { ConfigProvider, Layer, Effect, FileSystem, Path, Schedule } from 'effect'
import { cloudSend, cloudSessions, cloudStart, cloudStop } from '../src/contracts.ts'
import { cloudSessionsPlugin } from '../src/index.ts'

const remote = '0199a213-81c0-7800-8aa1-bbab2a035a53'

const account = (id: string, change: Partial<Pick<AccountView['account'], 'enabled'>> = {}, state: 'authenticated' | 'unauthenticated' = 'authenticated') =>
  ({
    account: {
      id,
      kind: 'codex',
      displayName: id,
      host: 'local',
      profileDir: null,
      secret: null,
      provider: null,
      priority: 0,
      labels: [],
      allowExtraUsage: false,
      enabled: change.enabled ?? true,
      createdAt: 0,
    },
    auth: { account: id, state, method: null, detail: '', checkedAt: 0 },
    quota: null,
    readDueAt: null,
  }) satisfies AccountView

/**
 * `codex` as a script: it notes how it was called and prints what the test put in `says`. Its lines are written by hand
 * from the public Codex source (rust-v0.180.0); no real CLI, account or provider takes part.
 */
const script = (dir: string) => `#!/bin/sh
if [ "$2" = "--help" ]; then cat '${dir}/help'; exit 0; fi
echo "$*" >> '${dir}/calls'
cat > '${dir}/stdin'
echo "home=$CODEX_HOME openai=\${OPENAI_API_KEY-none} codex=\${CODEX_API_KEY-none} files=$(ls -A | wc -l | tr -d ' ')" > '${dir}/seen'
. '${dir}/says'
`

const says = {
  done: `echo '{"type":"thread.started","thread_id":"${remote}"}'
echo '{"type":"turn.started"}'
echo '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"The test passes now."}}'
echo '{"type":"turn.completed","usage":{"input_tokens":0,"cached_input_tokens":0,"output_tokens":0}}'`,
  lost: `echo '{"type":"thread.started","thread_id":"${remote}"}'
echo '{"type":"turn.started"}'
echo 'Error: app-server stream disconnected: connection reset' >&2
exit 1`,
  unsure: `echo '{"type":"thread.started","thread_id":"${remote}"}'
echo 'Error: Check Cloud thread ${remote} (message 0199a213-9f00-7c11-9d1e-5a4f3c2b1a00) before retrying submission' >&2
exit 1`,
}

interface AccountState {
  accounts: ReadonlyArray<AccountView>
  lease: string | null
}

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
  const at = (name: string) => path.join(dir, name)
  yield* fs.writeFileString(at('codex'), script(dir))
  yield* fs.chmod(at('codex'), 0o755)
  yield* fs.writeFileString(at('help'), '--cloud --env <ENV_ID> --json --skip-git-repo-check')
  yield* fs.writeFileString(at('says'), says.done)
  yield* fs.writeFileString(at('calls'), '')
  /** What the account plugin would answer now. */
  const now: AccountState = { accounts: [account('codex-1')], lease: 'codex-1' }
  const root = at('clone')
  yield* fs.makeDirectory(root)
  const git = yield* makeGit({ environment: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } })
  const run = (...args: string[]) => git.text(args, { cwd: root })
  yield* run('init', '-b', 'main')
  yield* run('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'initial')
  yield* run('remote', 'add', 'origin', 'https://github.com/example/sample.git')
  yield* run('update-ref', 'refs/remotes/origin/main', 'HEAD')
  yield* run('config', 'protocol.https.allow', 'never')
  yield* run('config', 'url.file://' + root + '.git.insteadOf', 'https://github.com/example/sample.git')
  yield* run('clone', '--bare', '--local', root, root + '.git')
  const order = { message: 'Fix the test', environment: 'env-1', path: root, verifiedAccess: 'example/sample' } as const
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
          contribute(agentExternalCli).impl({ name: 'script', match: { keys: ['codex'] }, run: () => Effect.succeed({ binary: at('codex'), args: [] }) }),
          contribute(agentExternalAccount).impl({
            name: 'here',
            match: { keys: ['codex'] },
            run: () =>
              now.lease === null
                ? Effect.fail(new ExternalAccountUnavailable({ agent: 'codex', message: 'its plan is spent', hint: 'Wait for the reset.' }))
                : Effect.succeed({ account: now.lease, environment: { CODEX_HOME: `/profiles/${now.lease}`, OPENAI_API_KEY: 'from-the-lease' } }),
          }),
        ]),
      }),
      cloudSessionsPlugin({ expose: false }),
    ]).pipe(Effect.provide(Layer.mergeAll(layerEnvSecrets(), Layer.succeed(RuntimeConfig, config), Layer.succeed(TrustStore, trust))))
  }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: dir } }))))
  const calls = Effect.map(fs.readFileString(at('calls')), text => text.split('\n').filter(line => line !== ''))
  const listed = Effect.map(kernel.invoke(cloudSessions, {}), ({ sessions }) => sessions)

  return { order, run, fs, at, now, kernel, calls, listed }
})

const as = (kind: 'agent' | 'human') => withInvocation({ participant: { id: `${kind}-1`, kind }, scope: {}, correlationId: 'test' })
const here = <A, E>(body: Effect.Effect<A, E, Effect.Services<typeof setup> | NodeServices.NodeServices>) =>
  body.pipe(as('human'), Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.provide(NodeServices.layer))

describe('a Codex cloud session through the official CLI', () => {
  it.live('remembers access across commits only for the chosen repository, environment and account until reset in settings', () =>
    here(
      Effect.gen(function* () {
        const { order, kernel, run, now, fs, at } = yield* setup
        yield* kernel.invoke(cloudStart, { ...order, confirm: true })
        const again = { path: order.path, message: order.message, environment: order.environment, confirm: true } as const
        const needsAccess = (environment: string) =>
          Effect.gen(function* () {
            const refusal = yield* Effect.flip(kernel.invoke(cloudStart, { ...again, environment }))
            assert.include(String(refusal), 'verified Codex access')
          })
        yield* needsAccess('env-2')
        now.accounts = [account('codex-2')]
        yield* needsAccess(order.environment)
        now.accounts = [account('codex-1')]
        yield* run('remote', 'set-url', 'origin', 'https://github.com/example/other.git')
        yield* needsAccess(order.environment)
        yield* run('remote', 'set-url', 'origin', 'https://github.com/example/sample.git')
        yield* run('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'next')
        yield* run('--git-dir=' + order.path + '.git', 'fetch', order.path, 'main:main')
        yield* fs.writeFileString(at('says'), says.done.replaceAll(remote, remote.slice(0, -1) + '4'))
        const preview = yield* kernel.invoke(cloudStart, order)
        assert.notInclude(preview.plan.next, '--verified-access')
        assert.include(preview.plan.warnings.join(' '), 'example/sample · branch main · commit ' + (yield* run('rev-parse', 'HEAD')))
        assert.isTrue((yield* kernel.invoke(cloudStart, again)).sent)
        yield* kernel.invokeEncoded('config.unset', { key: 'cloud-sessions.verifiedAccess', scope: 'installation' })
        yield* needsAccess(order.environment)
      }),
    ),
  )
  it.live('rejects a stale tracking ref and an unreadable origin separately before Codex runs', () =>
    here(
      Effect.gen(function* () {
        const { order, kernel, run, fs, calls } = yield* setup
        yield* run('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'local')
        yield* run('update-ref', 'refs/remotes/origin/main', 'HEAD')
        const start = kernel.invoke(cloudStart, { ...order, confirm: true })
        assert.include(String(yield* Effect.flip(start)), 'differs')
        yield* fs.remove(order.path + '.git', { recursive: true })
        assert.include(String(yield* Effect.flip(start)), 'could not be read')
        assert.deepStrictEqual(yield* calls, [])
      }),
    ),
  )

  it.live('refuses missing access, changed refs, dirty files, jj and missing origin before submission', () =>
    here(
      Effect.gen(function* () {
        const { order, run, fs, kernel, calls, listed } = yield* setup
        const refuse = (verifiedAccess: string) => Effect.flip(kernel.invoke(cloudStart, { ...order, verifiedAccess, confirm: true }))
        yield* Effect.flip(kernel.invoke(cloudStart, { message: order.message, environment: order.environment, path: order.path, confirm: true }))
        yield* refuse('example/other')
        yield* fs.writeFileString(order.path + '/dirty', 'edit')
        yield* refuse(order.verifiedAccess)
        yield* fs.remove(order.path + '/dirty')
        yield* fs.makeDirectory(order.path + '/.jj')
        yield* refuse(order.verifiedAccess)
        yield* fs.remove(order.path + '/.jj', { recursive: true })

        yield* run('remote', 'remove', 'origin')
        yield* refuse(order.verifiedAccess)
        assert.deepStrictEqual(yield* calls, [])
        assert.deepStrictEqual(yield* listed, [])
      }),
    ),
  )

  it.live('without a person’s confirm nothing runs: the plan says what would leave, and an agent’s confirm is refused', () =>
    here(
      Effect.gen(function* () {
        const { order, kernel, calls, listed } = yield* setup
        const { sent, plan, session } = yield* kernel.invoke(cloudStart, order).pipe(as('agent'))
        assert.isFalse(sent)
        assert.isNull(session)
        assert.strictEqual(plan.account, 'codex-1')
        assert.include(plan.warnings.join('\n'), 'read-only')
        assert.include(plan.warnings.join('\n'), 'never tried against the real service')
        assert.include(plan.next, '--confirm')
        yield* kernel.invoke(cloudStart, { ...order, confirm: true }).pipe(as('agent'), Effect.flip)
        yield* kernel.invoke(cloudStart, { ...order, environment: '--remote', confirm: true }).pipe(Effect.flip)
        assert.deepStrictEqual(yield* calls, [])
        assert.deepStrictEqual(yield* listed, [])
      }),
    ),
  )

  it.live('a confirmed start: the message through stdin, an empty folder, the account’s own sign-in, and the answer back', () =>
    here(
      Effect.gen(function* () {
        const { order, fs, at, kernel, calls } = yield* setup
        const { sent, session } = yield* kernel.invoke(cloudStart, { ...order, confirm: true })
        assert.isTrue(sent)
        assert.include(session, {
          state: 'finished',
          remote,
          account: 'codex-1',
          environment: 'env-1',
          answer: 'The test passes now.',
          usage: null,
          canSend: true,
        })
        assert.deepStrictEqual(yield* calls, ['exec --cloud --env env-1 --json --skip-git-repo-check -'])
        assert.strictEqual(yield* fs.readFileString(at('stdin')), order.message)
        assert.strictEqual((yield* fs.readFileString(at('seen'))).trim(), 'home=/profiles/codex-1 openai=none codex=none files=0')
      }),
    ),
  )

  it.live('the next message goes to the same session, and is refused before the turn is claimed when its account cannot send', () =>
    here(
      Effect.gen(function* () {
        const { order, now, kernel, calls, listed } = yield* setup
        const { session } = yield* kernel.invoke(cloudStart, { ...order, confirm: true })
        const next = { session: session?.id ?? '', message: 'And the other one', confirm: true } as const
        const refused = Effect.gen(function* () {
          yield* Effect.flip(kernel.invoke(cloudSend, next))
          assert.include((yield* listed)[0], { state: 'finished', turn: 1, account: 'codex-1' })
          assert.lengthOf(yield* calls, 1)
        })
        now.accounts = [account('codex-2')]
        yield* refused
        now.accounts = [account('codex-1', { enabled: false }), account('codex-2')]
        yield* refused
        now.accounts = [account('codex-1', {}, 'unauthenticated'), account('codex-2')]
        yield* refused
        now.accounts = [account('codex-1'), account('codex-2')]
        // The list looks fine, and the account plugin refuses it or offers another one.
        now.lease = null
        yield* refused
        now.lease = 'codex-2'
        yield* refused

        now.lease = 'codex-1'
        yield* kernel.invoke(cloudSend, next).pipe(as('agent'), Effect.flip)
        const answer = yield* kernel.invoke(cloudSend, next)
        assert.include(answer.session, { state: 'finished', turn: 2 })
        assert.strictEqual((yield* calls)[1], `exec resume ${remote} --cloud --json --skip-git-repo-check -`)
      }),
    ),
  )

  it.live('a Codex without the cloud flags is refused, and nothing is recorded', () =>
    here(
      Effect.gen(function* () {
        const { order, fs, at, kernel, calls, listed } = yield* setup
        yield* fs.writeFileString(at('help'), '--json --skip-git-repo-check')
        const error = yield* Effect.flip(kernel.invoke(cloudStart, { ...order, confirm: true }))
        assert.include(`${error}`, '--cloud, --env')
        assert.deepStrictEqual(yield* calls, [])
        assert.deepStrictEqual(yield* listed, [])
      }),
    ),
  )

  it.live('a lost connection and a message that may have arrived take no other message, and start nothing twice', () =>
    here(
      Effect.gen(function* () {
        const { order, fs, at, kernel, calls } = yield* setup
        yield* fs.writeFileString(at('says'), says.lost)
        const lost = yield* kernel.invoke(cloudStart, { ...order, confirm: true })
        assert.include(lost.session, { state: 'unfollowed', canSend: false })
        yield* Effect.flip(kernel.invoke(cloudSend, { session: lost.session?.id ?? '', message: 'again', confirm: true }))
        yield* fs.writeFileString(at('says'), says.unsure.replaceAll(remote, '0199a213-81c0-7800-8aa1-bbab2a035a54'))
        const unsure = yield* kernel.invoke(cloudStart, { ...order, confirm: true })
        assert.include(unsure.session, { state: 'unsure', canSend: false })
        yield* Effect.flip(kernel.invoke(cloudStart, { ...order, confirm: true }))
        assert.lengthOf(yield* calls, 2)
      }),
    ),
  )

  it.live('a stop reaches the running process as Ctrl-C, and reads as asked, not as stopped', () =>
    here(
      Effect.gen(function* () {
        const { order, fs, at, kernel, listed } = yield* setup
        yield* fs.writeFileString(
          at('says'),
          `trap 'echo asked > "${at('stopped')}"; echo "Error: interrupted" >&2; exit 1' INT
echo '{"type":"thread.started","thread_id":"${remote}"}'
echo '{"type":"turn.started"}'
while :; do sleep 1; done`,
        )
        const { session } = yield* kernel.invoke(cloudStart, { ...order, wait: false, confirm: true })
        const id = session?.id ?? ''
        const until = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
          Effect.repeat(read, { schedule: Schedule.spaced('20 millis'), until: done })
        yield* until(listed, sessions => sessions[0]?.state === 'running')
        assert.include(yield* kernel.invoke(cloudStop, { session: id }), { state: 'stop-asked', canSend: false })
        yield* until(fs.exists(at('stopped')), Boolean)
        assert.include((yield* listed)[0], { state: 'stop-asked', canSend: false })
      }),
    ),
  )
})
