import { Effect, Option } from 'effect'
import type { FileSystem, Path } from 'effect'
import type { Git } from './git.ts'
import type { Jj } from './jj.ts'
import { PullRequestRefused } from './pull-request-contracts.ts'
import type { RepositoryRoot } from './pull-request-root.ts'

/**
 * One line per operation, newest first: its first description line, a tab, then the operation's end time as epoch
 * seconds with milliseconds (`time.end()` alone prints a local date and no separator between operations). Matching is
 * by description prefix because jj writes the remote name after it.
 */
const jjOpLogTemplate = 'description.first_line() ++ "\\t" ++ time.end().format("%s%.3f") ++ "\\n"'
const fetchDescription = 'fetch from git remote'

export interface LastFetchDependencies {
  readonly jj: Jj
  readonly git: Git
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
}

interface LastFetch {
  readonly root: string
  readonly vcs: 'jj' | 'git'
  readonly at: number | null
  readonly source: 'jj-op-log' | 'git-fetch-head' | 'none'
}

const jjFetchTime = Effect.fn('last fetch jj')(function* (deps: Pick<LastFetchDependencies, 'jj'>, root: string) {
  const output = yield* deps.jj.text(['op', 'log', '--no-graph', '-T', jjOpLogTemplate], { cwd: root, ignoreWorkingCopy: true }).pipe(
    Effect.mapError(
      error =>
        new PullRequestRefused({
          message: `jj could not read the operation log: ${error.stderr.trim() || error.hint}`,
          hint: 'Check that `jj` can read this repository (`jj op log`), then retry.',
        }),
    ),
  )
  for (const line of output.split('\n')) {
    if (line.length === 0) continue
    const tab = line.lastIndexOf('\t')
    const description = tab === -1 ? line : line.slice(0, tab)
    if (!description.startsWith(fetchDescription)) continue
    const raw = tab === -1 ? Number.NaN : Number(line.slice(tab + 1))
    if (!Number.isFinite(raw) || raw < 0)
      return yield* Effect.fail(
        new PullRequestRefused({
          message: 'jj recorded a fetch, but its time could not be read.',
          hint: 'Update jj (`jj --version`) so `jj op log` prints epoch seconds, then retry.',
        }),
      )
    return Math.round(raw * 1000)
  }

  return null
})

const headTime = Effect.fn('last fetch head time')(function* (deps: Pick<LastFetchDependencies, 'fs'>, file: string) {
  const stat = yield* Effect.result(deps.fs.stat(file))
  if (stat._tag === 'Failure') {
    if (stat.failure.reason._tag === 'NotFound') return null
    return yield* Effect.fail(
      new PullRequestRefused({
        message: `Git could not read FETCH_HEAD: ${stat.failure.message}`,
        hint: `Check that \`${file}\` is readable, then retry.`,
      }),
    )
  }

  return Option.isSome(stat.success.mtime) ? stat.success.mtime.value.getTime() : null
})

/** Each git worktree writes its own FETCH_HEAD and they share the fetched refs, so the newest of its own and the main one counts. */
const gitFetchTime = Effect.fn('last fetch git')(function* (deps: Pick<LastFetchDependencies, 'git' | 'fs' | 'path'>, root: string) {
  const output = yield* deps.git.text(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { cwd: root }).pipe(
    Effect.mapError(
      error =>
        new PullRequestRefused({
          message: `Git could not find its folder for ${root}: ${error.stderr.trim() || error.hint}`,
          hint: 'Check that `git status` works in this repository, then retry.',
        }),
    ),
  )
  const folders = [...new Set(output.split('\n').filter(line => line.length > 0))]
  const times = yield* Effect.forEach(folders, folder => headTime(deps, deps.path.join(folder, 'FETCH_HEAD')))
  const known = times.filter(time => time !== null)

  return known.length === 0 ? null : Math.max(...known)
})

/** When a repository last fetched from its remote, or `null` with `source: none` when it never did. */
export const readLastFetch = Effect.fn('vcs last fetch')(function* (deps: LastFetchDependencies, located: RepositoryRoot) {
  if (located.vcs === 'jj') {
    const at = yield* jjFetchTime(deps, located.root)
    return { root: located.root, vcs: 'jj' as const, at, source: at === null ? ('none' as const) : ('jj-op-log' as const) } satisfies LastFetch
  }
  const at = yield* gitFetchTime(deps, located.root)

  return { root: located.root, vcs: 'git' as const, at, source: at === null ? ('none' as const) : ('git-fetch-head' as const) } satisfies LastFetch
})
