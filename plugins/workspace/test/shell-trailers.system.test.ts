import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { configResolve, type ResolvedSetting } from '@notrecode/runtime-contracts/config-resolve'
import { toolsCorePlugin } from '@notrecode/tools-core'
import { shellRun } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { workspacesCreate } from '../src/contracts.ts'
import { workspacePlugin } from '../src/index.ts'
import { asThread, initGitRepo, initRepo, services } from './harness.ts'

/**
 * A commit an agent makes in its own shell gets the trailer jj writes itself: a thread workspace's commands run with a
 * `JJ_CONFIG` that adds `templates.commit_trailers`, so `jj commit` inside a `shell.run` carries
 * `Notrecode-Thread: notre://…` without going through `workspaces.snapshot`. The user's own jj config still applies — their
 * user-level settings stay loaded beside ours — which is what a replaced `JJ_CONFIG` would break.
 */

/** The installation identity `plugins/federation` serves. workspace reads it by operation id, so a stand-in is enough. */
const installationInfo = defineOperation({
  id: 'federation.installation.info',
  kind: 'query',
  description: 'Stand-in for the federation operation of the same id: the installation key a trailer names.',
  input: Schema.Struct({}),
  output: Schema.Struct({ did: Schema.String, url: Schema.String }),
})

const did = 'did:key:z6MkShellTrailerInstallationKeyForTests'

/** The user's own jj config, in the `JJ_CONFIG` a user's terminal carries; the author proves it stays in force. */
const userConfig = '[user]\nname = "Trailer User"\nemail = "trailer@notrecode.test"\n'

/**
 * The kernel this feature runs in: the workspace plugin, the tools that run the shell, and the two operations the
 * runtime and `plugins/federation` provide. Only the setting-off case needs `config.resolve`; without it the trailer is
 * on, which is the team plugin's default. `commitTrailers` is what that operation answers.
 */
const trailerKernel = (options: { readonly commitTrailers?: boolean } = {}) =>
  Effect.gen(function* () {
    const standIns = definePlugin({
      id: 'shell-trailers-stand-ins',
      version: '1',
      operations: [installationInfo, configResolve],
      setup: Effect.succeed([
        contribute(installationInfo).impl({
          name: 'installation',
          strength: 'default',
          run: () => Effect.succeed({ did, url: 'http://127.0.0.1:7340' }),
        }),
        contribute(configResolve).impl({
          name: 'setting',
          strength: 'default',
          run: (input): Effect.Effect<ResolvedSetting> =>
            Effect.succeed({ key: input.key, value: options.commitTrailers ?? true, source: 'thread', apply: 'live', threadScoped: true }),
        }),
      ]),
    })
    // Git needs a committer and a local submodule needs the file protocol: both are set per child, never globally.
    const environment = {
      JJ_USER: 'Plugin Jj',
      JJ_EMAIL: 'plugin@notrecode.test',
      GIT_AUTHOR_NAME: 'Plugin Git',
      GIT_AUTHOR_EMAIL: 'git@notrecode.test',
      GIT_COMMITTER_NAME: 'Plugin Git',
      GIT_COMMITTER_EMAIL: 'git@notrecode.test',
      GIT_ALLOW_PROTOCOL: 'file',
    }
    return yield* makeKernel([standIns, workspacePlugin({ command: 'jj', git: { command: 'git' }, environment }), toolsCorePlugin()])
  })

/**
 * Set for the length of one test: `shell.run` starts from the host environment, which these tests have to steer — the
 * `JJ_CONFIG` a user's terminal carries, and the switch. Restored after, so the next test starts clean.
 */
const withProcessEnv = (variables: Readonly<Record<string, string | undefined>>) => {
  const apply = Effect.sync(() => {
    const saved = new Map(Object.keys(variables).map(name => [name, globalThis.process.env[name]]))
    for (const [name, value] of Object.entries(variables)) {
      if (value === undefined) delete globalThis.process.env[name]
      else globalThis.process.env[name] = value
    }
    return saved
  })
  const restore = (saved: ReadonlyMap<string, string | undefined>) =>
    Effect.sync(() => {
      for (const [name, value] of saved) {
        if (value === undefined) delete globalThis.process.env[name]
        else globalThis.process.env[name] = value
      }
    })
  return <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R | import('effect').Scope.Scope> =>
    Effect.acquireUseRelease(apply, () => effect, restore)
}

type TrailerKernel = Effect.Success<ReturnType<typeof trailerKernel>>

/** The user's own jj config, written beside the repository the checks run in. */
const userJjConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-jj-config-' })
  const config = path.join(directory, 'config.toml')
  yield* fs.writeFileString(config, userConfig)

  return config
})

/** One command in the thread's workspace, as an agent writes it: `shell.run` with no background flag, so it completes. */
const shell = (options: { readonly kernel: TrailerKernel; readonly command: string; readonly thread?: string }) =>
  Effect.gen(function* () {
    const result = yield* options.kernel.invoke(shellRun, { command: options.command }).pipe(withInvocation(asThread(options.thread ?? 'tr1')))
    if (result._tag !== 'Completed') return yield* Effect.die(new Error(`shell.run started a background job: ${result.jobId}`))

    assert.strictEqual(result.exitCode, 0, result.stderr)
    return result
  })

const trailer = `Notrecode-Thread: notre://${did.slice('did:key:'.length)}/thread/tr1`

describe('commit trailers in an agent shell', () => {
  it.live(
    'a jj commit run through shell.run in a thread workspace carries the thread trailer, and the user config still applies',
    () =>
      Effect.gen(function* () {
        const repo = yield* initRepo
        const config = yield* userJjConfig
        const kernel = yield* trailerKernel()
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'tr1', project: repo.root }).pipe(withInvocation(asThread('tr1')))
        const command = 'echo work > note.txt && jj commit -m "feat: a shell commit"'
        yield* withProcessEnv({ JJ_CONFIG: config, NOTRECODE_NO_TRAILERS: undefined })(shell({ kernel, command }))
        const template = (what: string) => repo.jj.text(['log', '-r', '@-', '-T', what], { cwd: workspace.path })
        assert.include(yield* template('description'), trailer)
        // The same shell environment, one command later: the user's own settings are still loaded beside ours. The test repository
        // names an author of its own, which hides the user's from a plain list.
        const user = yield* withProcessEnv({ JJ_CONFIG: config, NOTRECODE_NO_TRAILERS: undefined })(
          shell({ kernel, command: 'jj config list --user --include-overridden' }),
        )
        assert.include(user.stdout, 'user.name = "Trailer User"')
        assert.include(user.stdout, 'templates.commit_trailers')
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'NOTRECODE_NO_TRAILERS=1 leaves the shell commit untagged, whatever the setting says',
    () =>
      Effect.gen(function* () {
        const repo = yield* initRepo
        const config = yield* userJjConfig
        const kernel = yield* trailerKernel()
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'tr1', project: repo.root }).pipe(withInvocation(asThread('tr1')))
        yield* withProcessEnv({ JJ_CONFIG: config, NOTRECODE_NO_TRAILERS: '1' })(
          shell({ kernel, command: 'echo work > note.txt && jj commit -m "feat: a shell commit"' }),
        )
        const description = yield* repo.jj.text(['log', '-r', '@-', '-T', 'description'], { cwd: workspace.path })
        assert.notInclude(description, 'Notrecode-Thread')
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'team.commitTrailers off for the thread leaves the shell commit untagged',
    () =>
      Effect.gen(function* () {
        const repo = yield* initRepo
        const config = yield* userJjConfig
        const kernel = yield* trailerKernel({ commitTrailers: false })
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'tr1', project: repo.root }).pipe(withInvocation(asThread('tr1')))
        yield* withProcessEnv({ JJ_CONFIG: config, NOTRECODE_NO_TRAILERS: undefined })(
          shell({ kernel, command: 'echo work > note.txt && jj commit -m "feat: a shell commit"' }),
        )
        const description = yield* repo.jj.text(['log', '-r', '@-', '-T', 'description'], { cwd: workspace.path })
        assert.notInclude(description, 'Notrecode-Thread')
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'a git workspace keeps the shell environment as it is: git 2.50 adds no trailer from config alone',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-git-' })
        const repo = yield* initGitRepo(path.join(root, 'app'))
        const config = yield* userJjConfig
        const kernel = yield* trailerKernel()
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'g1', project: repo.root }).pipe(withInvocation(asThread('g1')))
        const environment = yield* withProcessEnv({ JJ_CONFIG: config, NOTRECODE_NO_TRAILERS: undefined })(
          shell({ kernel, command: 'printenv JJ_CONFIG', thread: 'g1' }),
        )
        assert.strictEqual(environment.stdout.trim(), config)
        assert.strictEqual(workspace.vcs, 'git')
      }).pipe(Effect.provide(services)),
    60_000,
  )
})
