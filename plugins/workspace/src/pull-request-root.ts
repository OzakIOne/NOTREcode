import { Effect, Option } from 'effect'
import type { Git } from './git.ts'
import type { Jj } from './jj.ts'
import { PullRequestRefused } from './pull-request-contracts.ts'

/** The repository root a pull request or fetch read works in, and the VCS that owns it. */
export interface RepositoryRoot {
  readonly root: string
  readonly vcs: 'jj' | 'git'
}

export interface RepositoryRootDependencies {
  readonly jj: Jj
  readonly git: Git
}

/**
 * The repository a folder sits in, asked of the CLIs themselves: jj first (a colocated checkout is Jujutsu's), then
 * git. A folder in neither is refused with the one next step, never read as an empty repository. This repeats
 * `vcs-history.ts`'s `locate` on purpose until the branch-changes line lands (plans/work/zen-mode).
 */
export const pullRequestRoot = Effect.fn('pull request root')(function* (deps: RepositoryRootDependencies, path: string) {
  const jjRoot = yield* deps.jj.root({ cwd: path }).pipe(Effect.option)
  if (Option.isSome(jjRoot)) return { root: jjRoot.value, vcs: 'jj' as const } satisfies RepositoryRoot
  const gitRoot = yield* deps.git.text(['rev-parse', '--show-toplevel'], { cwd: path }).pipe(Effect.option)
  if (Option.isSome(gitRoot)) return { root: gitRoot.value, vcs: 'git' as const } satisfies RepositoryRoot

  return yield* Effect.fail(
    new PullRequestRefused({
      message: `${path} is not a jj or git repository.`,
      hint: 'Pass a repository path, or run `jj git init` (or `git init`) there, then retry.',
      reason: 'notRepository',
    }),
  )
})

/**
 * The repository's own `origin` remote URL, or undefined when it has none. A remote read that fails is a refusal with
 * a next step; a missing origin is only reported as absent, so the caller names the remote command in its own words.
 */
export const originRemote = Effect.fn('pull request origin remote')(function* (deps: RepositoryRootDependencies, located: RepositoryRoot) {
  if (located.vcs === 'git') {
    const config = yield* deps.git.raw(['config', '--get', 'remote.origin.url'], { cwd: located.root }).pipe(
      Effect.mapError(
        error =>
          new PullRequestRefused({
            message: `The git repository's remotes could not be read: ${error.stderr.trim() || error.hint}`,
            hint: 'Check that `git` can read this repository (`git status`), then retry.',
          }),
      ),
    )
    return config.exitCode === 0 ? config.stdout.trim() : undefined
  }
  const remotes = yield* deps.jj.text(['git', 'remote', 'list'], { cwd: located.root, ignoreWorkingCopy: true }).pipe(
    Effect.mapError(
      error =>
        new PullRequestRefused({
          message: `The jj repository's remotes could not be read: ${error.stderr.trim() || error.hint}`,
          hint: 'Check that `jj` can read this repository (`jj status`), then retry.',
        }),
    ),
  )

  return remotes
    .split('\n')
    .find(line => line.startsWith('origin '))
    ?.slice('origin '.length)
    .trim()
})
