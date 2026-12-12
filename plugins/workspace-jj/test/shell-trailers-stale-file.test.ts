import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel, withInvocation } from '@maocode/kernel'
import { toolsCorePlugin } from '@maocode/tools-core'
import { shellRun } from '@maocode/tools-core/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { workspacesCreate } from '../src/contracts.ts'
import { workspaceJjPlugin } from '../src/index.ts'
import { asThread, initRepo, services } from './harness.ts'

/**
 * The trailer file is written once per thread and reused for the life of the plugin. Everything it names — the
 * installation key today — can change inside that lifetime, and a file left behind would keep naming the old one. So a
 * changed link has to reach the next commit, not the next generation.
 */

/** The installation identity `plugins/federation` serves; workspace-jj reads it by operation id. */
const installationInfo = defineOperation({
  id: 'installation.info',
  kind: 'query',
  description: 'Stand-in for the federation operation of the same id: the installation key a trailer names.',
  input: Schema.Struct({}),
  output: Schema.Struct({ did: Schema.String, url: Schema.String }),
})

/** A key that changes between two turns of one test, as a re-keyed installation does. */
let did = 'did:key:z6MkFirstKey'

/** The kernel this feature runs in: the workspace plugin, the tools that run the shell, and the installation identity. */
const trailerKernel = () =>
  Effect.gen(function* () {
    const standIns = definePlugin({
      id: 'shell-trailers-stale-file-stand-ins',
      version: '1',
      operations: [installationInfo],
      setup: Effect.succeed([
        contribute(installationInfo).impl({
          name: 'installation',
          strength: 'default',
          run: () => Effect.succeed({ did, url: 'http://127.0.0.1:7340' }),
        }),
      ]),
    })
    // Git needs a committer and a local submodule needs the file protocol: both are set per child, never globally.
    const environment = {
      JJ_USER: 'Plugin Jj',
      JJ_EMAIL: 'plugin@maocode.test',
      GIT_AUTHOR_NAME: 'Plugin Git',
      GIT_AUTHOR_EMAIL: 'git@maocode.test',
      GIT_COMMITTER_NAME: 'Plugin Git',
      GIT_COMMITTER_EMAIL: 'git@maocode.test',
      GIT_ALLOW_PROTOCOL: 'file',
    }
    return yield* makeKernel([standIns, workspaceJjPlugin({ command: 'jj', git: { command: 'git' }, environment }), toolsCorePlugin()])
  })

/** Set for the length of one test: `shell.run` starts from the host environment, which these tests have to steer. */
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

/** A user-level jj config at a temporary path, as the user's own settings file would be. */
const userJjConfig = (config: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-jj-user-' })
    const file = path.join(directory, 'config.toml')
    yield* fs.writeFileString(file, config)
    return file
  })

/** One command in the thread's workspace, as an agent writes it: `shell.run` with no background flag, so it completes. */
const shell = (options: { readonly kernel: TrailerKernel; readonly command: string }) =>
  Effect.gen(function* () {
    const result = yield* options.kernel.invoke(shellRun, { command: options.command }).pipe(withInvocation(asThread('tr1')))
    if (result._tag !== 'Completed') return yield* Effect.die(new Error(`shell.run started a background job: ${result.jobId}`))
    assert.strictEqual(result.exitCode, 0, result.stderr)
    return result
  })

describe('a trailer file written before an installation key changed', () => {
  it.live(
    'a changed installation key reaches the next shell commit',
    () =>
      Effect.gen(function* () {
        did = 'did:key:z6MkFirstKey'
        const repo = yield* initRepo
        const config = yield* userJjConfig('[user]\nname = "Trailer User"\nemail = "trailer@maocode.test"\n')
        const kernel = yield* trailerKernel()
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'tr1', project: repo.root }).pipe(withInvocation(asThread('tr1')))
        yield* withProcessEnv({ JJ_CONFIG: config, NOTRECODE_NO_TRAILERS: undefined })(
          Effect.gen(function* () {
            yield* shell({ kernel, command: 'echo a > a.txt && jj commit -m "feat: one"' })
            did = 'did:key:z6MkSecondKey'
            yield* shell({ kernel, command: 'echo b > b.txt && jj commit -m "feat: two"' })
          }),
        )
        const description = yield* repo.jj.text(['log', '-r', '@-', '-T', 'description'], { cwd: workspace.path })
        assert.include(description, 'Maocode-Thread: mao://z6MkSecondKey/thread/tr1', 'the next commit names the key that is current now')
      }).pipe(Effect.provide(services)),
    60_000,
  )
})
