import { isSecretFile } from '@notrecode/tools-core/secret-files'
import type { Git } from '@notrecode/workspace/git'
import { Effect, FileSystem, Path } from 'effect'
import { CloudPreviewFailed, type CodeState, type Names } from './contracts.ts'

/** The shared list, and the Terraform values Claude Code's own upload rule also names. */
const looksSecret = (file: string) => isSecretFile(file) || /\.tfvars(?:\.json)?$/iu.test(file)

const shownNames = 50
/** `git ls-files` on a large repository prints far more than the default bound. */
const listingBytes = 64 * 1024 * 1024

/** The first ones, how many there are, and how many are left out when the list is cut. */
const cut = <A>(all: ReadonlyArray<A>) => ({
  shown: all.slice(0, shownNames),
  count: all.length > shownNames ? { total: all.length, more: all.length - shownNames } : { total: all.length },
})

const namesOf = (all: ReadonlyArray<string>): Names => {
  const { shown, count } = cut(all)
  return { names: shown, ...count }
}

/** What git printed, read into fields. */
export class GitOutput {
  /**
   * The host and repository a remote address names, never the user name or token it may hold. Null for a local path: it
   * names no host a provider could clone from.
   */
  static readonly origin = (address: string): CodeState['origin'] => {
    const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/]*@)?([^/:@]+)(?::\d+)?\/(.+)$/iu.exec(address)
    const scp = url === null ? /^(?:[^/]*@)?([^/:@]{2,}):(?!\/\/)(.+)$/u.exec(address) : null
    const [, host, rest] = url ?? scp ?? []
    if (host === undefined || rest === undefined || /^file:/iu.test(address)) return null
    const repository = rest
      .replace(/[?#].*$/u, '')
      .replace(/^\/+|\/+$/gu, '')
      .replace(/\.git$/u, '')
    // An `@` left over is a piece of a sign-in no rule here can tell from a name: no repository rather than a guess.
    return repository === '' || repository.includes('@') ? null : { host: host.toLowerCase(), repository }
  }

  /** What a person reads is cut; what leaves the machine is counted over every change. */
  static readonly changed = (output: string): CodeState['changed'] => {
    const all = GitOutput.status(output)
    const edits = all.filter(file => !file.untracked)
    const { shown, count } = cut(all)
    return {
      files: shown,
      ...count,
      edited: namesOf(edits.filter(file => !file.looksSecret).map(file => file.path)),
      editedSecrets: namesOf(edits.filter(file => file.looksSecret).map(file => file.path)),
    }
  }

  /** `git status --porcelain=v1 -z`: `XY path`, and a rename or a copy adds its old path as a field of its own. */
  static readonly status = (output: string): CodeState['changed']['files'] => {
    const fields = output.split('\0')
    const files: Array<CodeState['changed']['files'][number]> = []
    for (let index = 0; index < fields.length; index++) {
      const field = fields[index] ?? ''
      if (field.length < 4) continue
      const path = field.slice(3)
      files.push({ path, untracked: field.startsWith('??'), looksSecret: looksSecret(path) })
      if (/[RC]/u.test(field.slice(0, 2))) index++
    }
    // The ones to look at first, so a cut list never hides them.
    return files.toSorted((left, right) => Number(right.looksSecret) - Number(left.looksSecret))
  }
}

const lines = (output: string) => output.split('\n').filter(line => line !== '')

/**
 * What git knows about a folder, read from this machine alone: no fetch, no `ls-remote`. `GIT_OPTIONAL_LOCKS=0` keeps
 * `git status` from rewriting the index.
 */
export const readCodeState = Effect.fn('cloud code state')(function* (git: Git, folder: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const environment = { GIT_OPTIONAL_LOCKS: '0' }
  const notGit = (message: string) =>
    new CloudPreviewFailed({
      message,
      hint: 'Codex and Claude Code read the folder through git. Pass the folder of a git checkout (`--path <folder>`), for a jj workspace the main folder of its repository.',
    })

  const top = yield* git
    .text(['rev-parse', '--show-toplevel'], { cwd: folder, environment })
    .pipe(Effect.mapError(() => notGit(`${folder} is not inside a git checkout.`)))
  // A jj workspace without its own git folder, inside another checkout: git would answer for that other repository.
  for (let at = yield* fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder)); at !== top && at !== path.dirname(at); at = path.dirname(at))
    if (yield* fs.exists(path.join(at, '.jj')).pipe(Effect.orElseSucceed(() => false)))
      return yield* notGit(`${at} is a jj workspace git cannot see: git answers for ${top} instead.`)

  const run = { cwd: top, environment }
  const optional = (args: ReadonlyArray<string>) =>
    Effect.map(git.raw(args, run), result => (result.exitCode === 0 && result.stdout.trim() !== '' ? result.stdout.trim() : null))

  const address = yield* optional(['config', '--get', 'remote.origin.url'])
  const branch = yield* optional(['symbolic-ref', '--quiet', '--short', 'HEAD'])
  const commit = yield* optional(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  const onOrigin = branch === null ? null : yield* optional(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`])
  const holders = commit === null ? null : yield* optional(['for-each-ref', '--count=1', '--contains', commit, '--format=%(refname)', 'refs/remotes'])
  const unpushed = commit === null ? '0' : yield* git.text(['rev-list', '--count', 'HEAD', '--not', '--remotes'], run)
  const branches = lines(yield* git.text(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], run))
  const status = yield* git.text(['status', '--porcelain=v1', '-z', '--untracked-files=all'], { ...run, untrimmed: true, maxOutputBytes: listingBytes })
  const tracked = yield* git.text(['ls-files', '-z'], { ...run, untrimmed: true, maxOutputBytes: listingBytes })

  return {
    root: top,
    origin: address === null ? null : GitOutput.origin(address),
    hasOrigin: address !== null,
    branch,
    commit,
    commitOnRemote: holders !== null,
    branchOnOrigin: onOrigin === null ? 'missing' : onOrigin === commit ? 'same' : 'different',
    unpushedCommits: Number(unpushed),
    branches: namesOf(branches),
    changed: GitOutput.changed(status),
    trackedSecrets: namesOf(tracked.split('\0').filter(file => file !== '' && looksSecret(file))),
  } satisfies CodeState
})
