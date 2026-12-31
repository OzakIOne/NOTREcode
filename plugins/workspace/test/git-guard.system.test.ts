import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { human } from '@notrecode/kernel-test/invocation'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { shellRun } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { makeGit } from '../src/git.ts'
import { makeJj } from '../src/jj.ts'
import { workspacePlugin } from '../src/index.ts'

/**
 * A destructive git command in a colocated jj checkout is refused before `shell.run` spawns it: `git checkout -- a.txt`
 * overwrites the file and leaves jj's own record of the working copy behind, so `jj undo` cannot bring the content back.
 * The guard names the jj command that is reversible instead, and a plain git repository keeps running git as before.
 */

const environment = {
  JJ_USER: 'Plugin Jj',
  JJ_EMAIL: 'plugin@notrecode.test',
  GIT_AUTHOR_NAME: 'Plugin Git',
  GIT_AUTHOR_EMAIL: 'git@notrecode.test',
  GIT_COMMITTER_NAME: 'Plugin Git',
  GIT_COMMITTER_EMAIL: 'git@notrecode.test',
  GIT_ALLOW_PROTOCOL: 'file',
}

/**
 * The thread's project is the repository the shell works in: `workspace.root` answers it for a thread with no workspace
 * of its own, which is the shell an agent runs in a checkout it did not create.
 */
const services = (root: string) => Layer.mergeAll(NodeServices.layer, temporaryDatabase('git-guard.db'), Workspace.layer(root), ShellJobs.layer)

/** One command in the thread's project, as an agent writes it: `shell.run` with no background flag, so it completes. */
const shell = (options: { readonly kernel: KernelShape; readonly root: string; readonly command: string }) =>
  options.kernel
    .invoke(shellRun, { command: options.command })
    .pipe(withInvocation(human('alice', { scope: { thread: 'g1', project: options.root }, correlationId: 'corr-g1' })))

/** The guarded kernel for one installation root, built and used inside the same region: its setups need the services. */
const inGuardKernel = <A, E>(root: string, body: (kernel: KernelShape) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([workspacePlugin({ command: 'jj', git: { command: 'git' }, environment }), toolsCorePlugin()])
    return yield* body(kernel)
  }).pipe(Effect.provide(services(root)))

/** A colocated jj checkout: `a.txt` is committed as `one` and the working copy holds `two`. */
const colocatedRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-colocated-' })
  const jj = yield* makeJj({ command: 'jj', environment })
  yield* jj.text(['git', 'init', '--colocate'], { cwd: root })
  yield* fs.writeFileString(path.join(root, 'a.txt'), 'one')
  yield* jj.text(['commit', '-m', 'one'], { cwd: root })
  yield* fs.writeFileString(path.join(root, 'a.txt'), 'two')

  return { root }
})

/** A plain git repository with nothing above it: `a.txt` is committed as `one` and the working copy holds `two`. */
const plainGitRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-plain-git-' })
  const git = yield* makeGit({ command: 'git', environment })
  yield* git.text(['init', '-b', 'main'], { cwd: root })
  yield* fs.writeFileString(path.join(root, 'a.txt'), 'one')
  yield* git.text(['add', '-A'], { cwd: root })
  yield* git.text(['-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', 'one'], { cwd: root })
  yield* fs.writeFileString(path.join(root, 'a.txt'), 'two')

  return { root }
})

describe('destructive git in a shell', () => {
  it.live(
    'a colocated jj checkout refuses `git checkout -- a.txt` and leaves the file alone',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repo = yield* colocatedRepo
        const file = path.join(repo.root, 'a.txt')
        const refused = yield* inGuardKernel(repo.root, kernel => Effect.flip(shell({ kernel, root: repo.root, command: 'git checkout -- a.txt' })))
        assert.strictEqual(refused._tag, 'OperationDenied')
        const reason = refused._tag === 'OperationDenied' ? refused.reason : ''
        assert.include(reason, 'colocated jj checkout')
        assert.include(reason, 'jj restore')
        assert.strictEqual(yield* fs.readFileString(file), 'two')
        // A read-only git command still runs: the guard names verbs that change files or the index, not git itself.
        const status = yield* inGuardKernel(repo.root, kernel => shell({ kernel, root: repo.root, command: 'git status --short' }))
        assert.strictEqual(status._tag, 'Completed')
        assert.strictEqual(status._tag === 'Completed' ? status.exitCode : -1, 0)
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    60_000,
  )

  it.live(
    'a plain git repository runs the same command',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repo = yield* plainGitRepo
        const result = yield* inGuardKernel(repo.root, kernel => shell({ kernel, root: repo.root, command: 'git checkout -- a.txt' }))
        assert.strictEqual(result._tag, 'Completed')
        assert.strictEqual(result._tag === 'Completed' ? result.exitCode : -1, 0)
        assert.strictEqual(yield* fs.readFileString(path.join(repo.root, 'a.txt')), 'one')
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    60_000,
  )
})
