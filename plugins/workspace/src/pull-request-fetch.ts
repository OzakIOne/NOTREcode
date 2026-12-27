import { processState } from '@notrecode/kernel/process-state'
import { contribute, type EachContribution } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { type Leftover, leftoverFailure, LeftoverOwner, leftoversReap, leftoversScan, type Outcome } from '@notrecode/leftovers/contracts'
import { Clock, Config, Effect, type FileSystem, Option, type Path, Redacted, Schema, Semaphore } from 'effect'
import { Base64 } from 'effect/encoding'
import { GitCommandFailed } from './command-errors.ts'
import type { Git, GitResult } from './git.ts'
import type { VcsKind } from './vcs-contracts.ts'
import { PullRequestForgeFailed, type PullRequestNotFound, type PullRequestRefs, PullRequestUnfetchable } from './vcs-source-contracts.ts'

/**
 * How a pull request's commits reach a repository, the same for every forge: its head and base are fetched with plain
 * git into `refs/pr/<n>/head` and `refs/pr/<n>/base`, a namespace no branch, bookmark or jj import touches. A forge only
 * says what the pull request is and which ref serves its head. Every fetch is recorded in a ledger under the
 * installation's home, and the `pull-request-ref` leftover kind lists and deletes the refs of a closed, merged or stale
 * pull request (golden rule 13).
 */

/** The leftover kind the ledger's refs are listed and removed under. */
export const pullRequestRefKind = 'pull-request-ref'

/** What a forge says about one pull request before any commit is fetched. */
export interface ForgePullRequest {
  readonly number: number
  readonly title: string
  readonly url: string
  /** The repository the pull request was opened on, as a URL git can clone. */
  readonly repositoryUrl: string
  readonly state: PullRequestRefs['state']
  readonly author: string
  readonly crossRepository: boolean
  /** The fork's `owner/name`, when the head lives in another repository and the forge still names it. */
  readonly fork: string | null
  readonly headName: string
  readonly baseName: string
  readonly headCommit: string
  readonly baseCommit: string | null
}

/** Reaches the forge's own copy of the repository with its token, for a machine whose git has no credentials for it. */
export interface ForgeGitAccess {
  /** The repository's URL on the forge the token belongs to. */
  readonly url: string
  /** Hands git the token: through the environment, so no command line, log or stored credential holds it. */
  readonly environment: Readonly<Record<string, string>>
  /** The next step when the forge refuses the token's read of the code. */
  readonly hint: string
}

/**
 * The environment that lets one git command read one repository with a token. The header is bound to the forge's origin,
 * redirects are refused and no credential helper is asked or told, so the token goes to that host and is kept nowhere.
 */
export const forgeGitAccess = (input: {
  /** Where the forge serves repositories, `https://gitlab.com`. */
  readonly root: string
  readonly repository: string
  readonly user: string
  readonly token: Redacted.Redacted
  readonly hint: string
}): ForgeGitAccess => {
  const root = input.root.replace(/\/+$/u, '')
  const url = `${root}/${input.repository}.git`
  const settings = [
    [`http.${originOf(root)}/.extraHeader`, `Authorization: Basic ${Base64.encode(`${input.user}:${Redacted.value(input.token)}`)}`],
    ['http.followRedirects', 'false'],
    ['credential.helper', ''],
    // The longest `insteadOf` wins: a person's own rewrite (https to ssh) must not send this fetch elsewhere.
    [`url.${url}.insteadOf`, url],
  ] as const

  return {
    url,
    environment: {
      GIT_ASKPASS: '',
      GIT_CONFIG_COUNT: String(settings.length),
      ...Object.fromEntries(
        settings.flatMap(([key, value], index) => [
          [`GIT_CONFIG_KEY_${index}`, key],
          [`GIT_CONFIG_VALUE_${index}`, value],
        ]),
      ),
    },
    hint: input.hint,
  }
}

/** One forge as the fetch needs it. */
export interface PullRequestForge {
  readonly name: string
  /** The ref the forge serves a pull request's head under. */
  readonly headRef: (number: number) => string
  readonly read: (number: number) => Effect.Effect<ForgePullRequest, PullRequestNotFound | PullRequestForgeFailed>
  /** Undefined when only this machine's own git credentials can reach the code. */
  readonly access: Effect.Effect<ForgeGitAccess, PullRequestForgeFailed> | undefined
}

/** `https://host` of a URL a forge wrote. */
const originOf = (url: string) => url.split('/').slice(0, 3).join('/')

const refsOf = (number: number) => ({ head: `refs/pr/${number}/head`, base: `refs/pr/${number}/base` })

const commitPattern = /^[0-9a-f]{40,64}$/u

/** Where a side can be read from, best first. A merged pull request's base branch holds its commits already, so the diff starts at the commit the forge recorded. */
const sidesOf = (forge: Pick<PullRequestForge, 'headRef'>, pull: ForgePullRequest) => {
  const branch = `refs/heads/${pull.baseName}`
  const recorded = pull.baseCommit === null ? [] : [pull.baseCommit]

  return {
    // GitLab deletes the ref of a merge request closed for a while; its commit is still served by id.
    head: [forge.headRef(pull.number), pull.headCommit],
    base: pull.state === 'merged' ? [...recorded, branch] : [branch, ...recorded],
  } satisfies Record<string, ReadonlyArray<string>>
}

/** The remote answered and does not serve what was asked, as opposed to a remote nobody can reach. */
const isAbsent = (answer: GitResult) => /couldn't find remote ref|not our ref|unadvertised object|remote ref does not exist/iu.test(answer.stderr)

const refusedCredentials = (answer: GitResult) =>
  /authentication failed|could not read (?:username|password)|access denied|not allowed|permission|requested url returned error: (?:401|403|404)|repository .*not found/iu.test(
    answer.stderr,
  )

/** The head no source serves, with the one next step for a fork and for a remote that is not the pull request's repository. */
const headMissing = (forge: Pick<PullRequestForge, 'headRef'>, pull: ForgePullRequest, remote: string) => {
  const ref = forge.headRef(pull.number)
  const fork = pull.fork
  const owner = fork?.split('/')[0] ?? 'fork'

  return new PullRequestUnfetchable({
    number: pull.number,
    repository: fork,
    message:
      fork === null
        ? `${remote} does not serve ${ref}: the remote is not the pull request's repository, or it refuses pull request refs.`
        : `${remote} does not serve ${ref}: its fork ${fork} may be deleted or private.`,
    hint:
      fork === null
        ? `Pass the remote that points at the repository the pull request was opened on (\`--remote upstream\`), or add it: \`git remote add upstream ${pull.repositoryUrl}\`.`
        : `Add the fork and fetch its branch by hand: \`git remote add ${owner} ${originOf(pull.url)}/${fork}.git\`, then \`git fetch ${owner} ${pull.headName}\`.`,
  })
}

const LedgerEntry = Schema.Struct({
  gitDir: Schema.String,
  root: Schema.String,
  number: Schema.Int,
  remote: Schema.String,
  forge: Schema.String,
  state: Schema.Literals(['open', 'closed', 'merged']),
  fetchedAt: Schema.Int,
  owner: LeftoverOwner,
})
/** One fetched pull request in the ledger: which repository holds its refs, who asked, and what the forge last said. */
type LedgerEntry = typeof LedgerEntry.Type
const Ledger = Schema.fromJsonString(Schema.Array(LedgerEntry))
const decodeLedger = Schema.decodeUnknownOption(Ledger)
const encodeLedger = Schema.encodeEffect(Ledger)

const leftoverIdOf = (entry: { readonly gitDir: string; readonly number: number }) => `${pullRequestRefKind}:${entry.gitDir}#${entry.number}`

const dayMillis = 86_400_000

/**
 * Whether a fetched pull request's refs are a leftover: the forge last called it closed or merged, or nobody fetched it
 * again for `olderThanDays` (an open pull request a person stopped reading). `leftovers.list` judges the owner.
 */
const isLeftover = (entry: { readonly state: string; readonly fetchedAt: number }, now: number, olderThanDays: number) =>
  entry.state !== 'open' || entry.fetchedAt <= now - olderThanDays * dayMillis

/** The pure rules of the fetch: which sources serve a side, what a missing head says, and what the sweep lists. */
export const PullRequestFetch = { refsOf, sidesOf, headMissing, leftoverIdOf, isLeftover }

/**
 * `<home>/vcs/pull-request-refs.json`; undefined (no home known) records nothing. A plugin reads it once, in its setup:
 * an operation's caller may run under another configuration than the installation's.
 */
export const pullRequestLedger = Effect.gen(function* () {
  const explicit = yield* Config.option(Config.String('NOTRECODE_HOME'))
  if (Option.isSome(explicit)) return `${explicit.value}/vcs/pull-request-refs.json`
  const userHome = yield* Config.option(Config.String('HOME'))

  return Option.isSome(userHome) ? `${userHome.value}/.notrecode/vcs/pull-request-refs.json` : undefined
}).pipe(Effect.orElseSucceed(() => undefined))

/** Every plugin that fetches writes the one ledger, so its read-modify-write takes turns across them. */
const ledgerLock = processState({ key: '@notrecode/workspace/pull-request-fetch#ledgerLock', make: () => Semaphore.makeUnsafe(1) })

export interface PullRequestFetchDependencies {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly git: Git
  /** The ledger of fetched refs, from `pullRequestLedger`. */
  readonly ledgerFile: string | undefined
}

/** The repository a pull request is fetched into, and the remote it is fetched from. */
export interface FetchTarget {
  readonly root: string
  readonly vcs: VcsKind
  readonly gitDir: string
  readonly remote: string
  readonly url: string
}

export const makePullRequestFetch = ({ fs, path, git: runner, ledgerFile }: PullRequestFetchDependencies) => {
  const run = (args: ReadonlyArray<string>, cwd: string, environment: Readonly<Record<string, string>> = {}) =>
    runner
      // A fetch never waits on a password prompt nobody sees, and answers in the English the checks below read.
      .answer(args, { cwd, timeoutMs: 120_000, environment: { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...environment } })
      .pipe(Effect.map(answer => ({ answer: { ...answer, stderr: answer.stderr.trim() }, command: runner.commandLine(args) })))
  const git = (gitDir: string, args: ReadonlyArray<string>, environment?: Readonly<Record<string, string>>) =>
    run([`--git-dir=${gitDir}`, ...args], gitDir, environment)

  /** git's stdout, or a `GitCommandFailed` naming the command. */
  const gitText = (gitDir: string, args: ReadonlyArray<string>, hint: string) =>
    Effect.flatMap(git(gitDir, args), ({ answer, command }) =>
      answer.exitCode === 0
        ? Effect.succeed(answer.stdout)
        : Effect.fail(new GitCommandFailed({ command, exitCode: answer.exitCode, stderr: answer.stderr, hint })),
    )

  /** The git directory refs are written to: the common dir of a git checkout, jj's backing store (colocated or not). */
  const gitDirOf = Effect.fn('pull-request git-dir')(function* (root: string, vcs: VcsKind) {
    if (vcs === 'jj') {
      const pointer = yield* fs.readFileString(path.join(root, '.jj', 'repo')).pipe(Effect.option)
      const repoDir = Option.isSome(pointer) ? path.resolve(root, '.jj', pointer.value.trim()) : path.join(root, '.jj', 'repo')
      const target = yield* fs.readFileString(path.join(repoDir, 'store', 'git_target')).pipe(Effect.option)
      if (Option.isSome(target)) return path.resolve(repoDir, 'store', target.value.trim())
      return yield* new GitCommandFailed({
        command: `read ${path.join(repoDir, 'store', 'git_target')}`,
        exitCode: -1,
        stderr: 'this jj repository has no git backend',
        hint: 'Pull requests are read through git: re-create the repository with `jj git init --colocate`, or open it from a git clone.',
      })
    }
    const { answer, command } = yield* run(['rev-parse', '--path-format=absolute', '--git-common-dir'], root)
    if (answer.exitCode !== 0)
      return yield* new GitCommandFailed({
        command,
        exitCode: answer.exitCode,
        stderr: answer.stderr,
        hint: `Check that ${root} is a git checkout (\`git -C ${root} status\`).`,
      })

    return answer.stdout
  })

  /** Where to fetch from: the remote named, else `origin`, else the only one. */
  const targetOf = Effect.fn('pull-request remote')(function* (located: { readonly root: string; readonly vcs: VcsKind }, named: string | undefined) {
    const gitDir = yield* gitDirOf(located.root, located.vcs)
    const listed = (yield* gitText(gitDir, ['remote'], 'Check the repository with `git remote -v`.')).split('\n').filter(line => line.length > 0)
    const remote = named ?? (listed.includes('origin') ? 'origin' : listed.length === 1 ? listed[0] : undefined)
    if (remote === undefined || !listed.includes(remote))
      return yield* new PullRequestForgeFailed({
        message:
          remote !== undefined && listed.length > 0
            ? `This repository has no remote ${remote}.`
            : listed.length === 0
              ? 'This repository has no remote, so it has no pull requests to fetch.'
              : `This repository has several remotes and no origin: ${listed.join(', ')}.`,
        hint:
          listed.length === 0
            ? 'Add the repository the pull requests are opened on: `git remote add origin <url>`.'
            : `Pass the remote the pull request was opened on: \`--remote ${listed[0] ?? 'origin'}\`.`,
      })
    // The configured URL, not `git remote get-url`, which expands `insteadOf`: the URL a person wrote names the forge.
    const url = yield* gitText(gitDir, ['config', '--get', `remote.${remote}.url`], `Check the remote with \`git remote get-url ${remote}\`.`)

    return { ...located, gitDir, remote, url } satisfies FetchTarget
  })

  /** The commit a ref names, or undefined. */
  const commitOf = (gitDir: string, ref: string) =>
    git(gitDir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).pipe(
      Effect.map(({ answer }) => (answer.exitCode === 0 && answer.stdout.length > 0 ? answer.stdout : undefined)),
    )

  const fetchArgs = (from: string, specs: ReadonlyArray<string>) => [
    '-c',
    'fetch.recurseSubmodules=false',
    'fetch',
    '--no-tags',
    '--no-write-fetch-head',
    '--quiet',
    from,
    ...specs,
  ]

  /**
   * Fetches with this machine's own git credentials first, which is how the person's own `git fetch` works; when they do
   * not open the remote, with the forge's token on the forge's own address.
   */
  const fetchSpecs = Effect.fn('pull-request fetch refs')(function* (target: FetchTarget, forge: PullRequestForge, specs: ReadonlyArray<string>) {
    const own = yield* git(target.gitDir, fetchArgs(target.remote, specs))
    if (own.answer.exitCode === 0) return true
    if (isAbsent(own.answer)) return false
    if (forge.access === undefined)
      return yield* new GitCommandFailed({
        command: own.command,
        exitCode: own.answer.exitCode,
        stderr: own.answer.stderr,
        hint: `Run \`git fetch ${target.remote}\` in a terminal: the remote must be reachable and readable with this machine's git credentials.`,
      })
    const access = yield* forge.access
    const byToken = yield* git(target.gitDir, fetchArgs(access.url, specs), access.environment)
    if (byToken.answer.exitCode === 0) return true
    if (isAbsent(byToken.answer)) return false
    if (refusedCredentials(byToken.answer))
      return yield* new PullRequestForgeFailed({
        message: `${forge.name} lists this pull request but refused its code: neither this machine's git credentials nor the ${forge.name} token may read the repository.`,
        hint: access.hint,
      })
    return yield* new GitCommandFailed({
      command: byToken.command,
      exitCode: byToken.answer.exitCode,
      stderr: byToken.answer.stderr,
      hint: `Check that this machine reaches ${originOf(access.url)}, then open the pull request again.`,
    })
  })

  /** Writes `ref` from the first source that serves it; a commit the repository already holds needs no remote. */
  const fetchSide = Effect.fnUntraced(function* (target: FetchTarget, forge: PullRequestForge, sources: ReadonlyArray<string>, ref: string) {
    for (const source of sources) {
      if (commitPattern.test(source) && (yield* commitOf(target.gitDir, source)) !== undefined) {
        yield* gitText(target.gitDir, ['update-ref', ref, source], 'Check that the repository is writable (`git update-ref`).')
        return true
      }
      if (yield* fetchSpecs(target, forge, [`+${source}:${ref}`])) return true
    }

    return false
  })

  const fetchBoth = Effect.fnUntraced(function* (target: FetchTarget, forge: PullRequestForge, pull: ForgePullRequest) {
    const refs = refsOf(pull.number)
    const sides = sidesOf(forge, pull)
    if (yield* fetchSpecs(target, forge, [`+${sides.head[0]}:${refs.head}`, `+${sides.base[0]}:${refs.base}`])) return
    if (!(yield* fetchSide(target, forge, sides.head, refs.head))) return yield* headMissing(forge, pull, target.remote)
    if (!(yield* fetchSide(target, forge, sides.base, refs.base)))
      return yield* new PullRequestUnfetchable({
        number: pull.number,
        repository: pull.fork,
        message: `The base branch ${pull.baseName} is gone from ${target.remote}, and so is the commit the pull request was based on.`,
        hint: `Read the pull request on ${forge.name}: ${pull.url}`,
      })
  })

  /** Ledger read-modify-write, one at a time inside this process; a ledger that does not decode reads as empty. */
  const noEntries: ReadonlyArray<LedgerEntry> = []
  const editLedger = (change: (entries: ReadonlyArray<LedgerEntry>) => ReadonlyArray<LedgerEntry>) =>
    ledgerLock.withPermits(1)(
      Effect.gen(function* () {
        if (ledgerFile === undefined) return noEntries
        const text = yield* fs.readFileString(ledgerFile).pipe(Effect.orElseSucceed(() => '[]'))
        const before = Option.getOrElse(decodeLedger(text), () => noEntries)
        const after = change(before)
        if (after !== before) {
          yield* fs.makeDirectory(path.dirname(ledgerFile), { recursive: true })
          const temporary = `${ledgerFile}.tmp`
          yield* fs.writeFileString(temporary, yield* encodeLedger(after))
          yield* fs.rename(temporary, ledgerFile)
        }

        return after
      }),
    )

  const record = (entry: LedgerEntry) =>
    editLedger(entries => [...entries.filter(other => !(other.gitDir === entry.gitDir && other.number === entry.number)), entry]).pipe(
      // The refs are fetched either way; a ledger that cannot be written only leaves them to `git update-ref -d` by hand.
      Effect.catch(error => Effect.logWarning('pull-request ledger write failed', error)),
      Effect.asVoid,
    )

  /** Fetches one pull request and answers its pinned commits. */
  const fetch = Effect.fn('pull-request fetch')(function* (input: {
    readonly target: FetchTarget
    readonly forge: PullRequestForge
    readonly number: number
    readonly thread: string | undefined
  }) {
    const { target, forge, number } = input
    const invocation = yield* CurrentInvocation
    const refs = refsOf(number)

    let pull = yield* forge.read(number)
    yield* fetchBoth(target, forge, pull)
    let head = yield* commitOf(target.gitDir, refs.head)
    let attempts = 1
    if (head !== pull.headCommit) {
      // A push between the forge's answer and the fetch: ask again once, then refuse rather than show another head.
      attempts = 2
      pull = yield* forge.read(number)
      yield* fetchBoth(target, forge, pull)
      head = yield* commitOf(target.gitDir, refs.head)
    }
    if (head === undefined || head !== pull.headCommit)
      return yield* new PullRequestUnfetchable({
        number,
        repository: pull.fork,
        message: `${target.remote} served ${refs.head} at ${(head ?? 'nothing').slice(0, 12)}, but ${forge.name} reports the head at ${pull.headCommit.slice(0, 12)}.`,
        hint: `Wait for ${forge.name} to finish processing the last push, then open the pull request again.`,
      })
    const base = yield* commitOf(target.gitDir, refs.base)
    if (base === undefined)
      return yield* new GitCommandFailed({
        command: `git rev-parse ${refs.base}`,
        exitCode: 1,
        stderr: `${refs.base} is missing after the fetch`,
        hint: `Run \`git fetch ${target.remote} ${pull.baseName}\` in a terminal to see what the remote serves.`,
      })
    const mergeBase = yield* gitText(
      target.gitDir,
      ['merge-base', refs.base, refs.head],
      `The head shares no history with ${pull.baseName}: read the pull request on ${forge.name} (${pull.url}).`,
    )

    const now = yield* Clock.currentTimeMillis
    const participant = invocation.participant
    yield* record({
      gitDir: target.gitDir,
      root: target.root,
      number,
      remote: target.remote,
      forge: forge.name,
      state: pull.state,
      fetchedAt: now,
      owner: {
        thread: input.thread ?? invocation.scope.thread ?? null,
        by: { id: participant.id, kind: participant.kind },
        test: false,
        pid: null,
        since: now,
      },
    })
    yield* Effect.annotateCurrentSpan({ number, attempts, refs: 2, crossRepository: pull.crossRepository })

    return {
      root: target.root,
      vcs: target.vcs,
      pullRequest: {
        number,
        title: pull.title,
        url: pull.url,
        state: pull.state,
        author: pull.author,
        crossRepository: pull.crossRepository,
        headRef: refs.head,
        baseRef: refs.base,
        headCommitId: head,
        baseCommitId: base,
        mergeBaseCommitId: mergeBase,
        headName: pull.headName,
        baseName: pull.baseName,
      } satisfies PullRequestRefs,
    }
  })

  /** The ledger's entries that are leftovers under the criteria, as `leftovers.list` rows. */
  const scan = (criteria: { readonly olderThanDays: number; readonly project: string | null; readonly thread?: string | null | undefined }) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const entries = yield* editLedger(entries => entries)
      const only = criteria.thread ?? null
      const due = entries.filter(
        entry =>
          (only === null ? isLeftover(entry, now, criteria.olderThanDays) : entry.owner?.thread === only) &&
          (criteria.project === null || entry.root === criteria.project || entry.root.startsWith(`${criteria.project}/`)),
      )
      return yield* Effect.forEach(
        due,
        entry =>
          Effect.gen(function* () {
            const gone = !(yield* fs.exists(entry.gitDir).pipe(Effect.orElseSucceed(() => false)))
            const refs = refsOf(entry.number)
            const reason =
              entry.state === 'open'
                ? only === null
                  ? `not read for ${criteria.olderThanDays} days`
                  : `still open on ${entry.forge}`
                : `${entry.state} on ${entry.forge}`
            const row: Leftover = {
              id: leftoverIdOf(entry),
              kind: pullRequestRefKind,
              title: `pull request #${entry.number} refs in ${path.basename(entry.root)}`,
              detail: gone
                ? `its repository at ${entry.root} is gone; removing forgets the record`
                : `${reason}; removing deletes ${refs.head} and ${refs.base} (branches, bookmarks and the working copy are untouched)`,
              since: entry.fetchedAt,
              removable: true,
              blocker: null,
              owner: entry.owner,
              ownerGone: false,
              project: entry.root,
              path: null,
              gone,
            }

            return row
          }),
        { concurrency: 4 },
      )
    }).pipe(Effect.withSpan('leftovers scan pull-request refs'), Effect.mapError(leftoverFailure))

  /** Deletes the refs of the ids a fresh scan still lists, then drops their ledger rows; everything else is reported. */
  const reap = (input: {
    readonly ids: ReadonlyArray<string>
    readonly olderThanDays: number
    readonly project: string | null
    readonly thread?: string | null | undefined
  }) =>
    Effect.gen(function* () {
      const fresh = yield* scan(input)
      const listed = new Set(fresh.map(row => row.id))
      const entries = yield* editLedger(entries => entries)
      const outcomes = yield* Effect.forEach(input.ids, id =>
        Effect.gen(function* () {
          const entry = entries.find(candidate => leftoverIdOf(candidate) === id)
          if (entry === undefined || !listed.has(id))
            return { id, removed: false, message: 'Not a pull request ref this installation lists any more: run leftovers.list again.' } satisfies Outcome
          if (yield* fs.exists(entry.gitDir).pipe(Effect.orElseSucceed(() => false))) {
            const refs = refsOf(entry.number)
            for (const ref of [refs.head, refs.base]) {
              const { answer, command } = yield* git(entry.gitDir, ['update-ref', '-d', ref])
              // A ref someone already deleted is the state removal wants; any other refusal keeps the record.
              if (answer.exitCode !== 0 && (yield* commitOf(entry.gitDir, ref)) !== undefined)
                return { id, removed: false, message: `${command} failed: ${answer.stderr}. Check that the repository is writable.` } satisfies Outcome
            }
          }

          return { id, removed: true, message: `deleted the refs of pull request #${entry.number}` } satisfies Outcome
        }),
      )
      const removed = new Set(outcomes.flatMap(outcome => (outcome.removed ? [outcome.id] : [])))
      if (removed.size > 0) yield* editLedger(entries => entries.filter(entry => !removed.has(leftoverIdOf(entry))))

      return outcomes
    }).pipe(Effect.withSpan('leftovers reap pull-request refs', { attributes: { ids: input.ids.length } }), Effect.mapError(leftoverFailure))

  /** Contributed once, by the workspace plugin: the ledger holds what every forge fetched. */
  const leftovers: ReadonlyArray<EachContribution> = [
    whenLoaded(contribute(leftoversScan).impl({ name: 'pull-request-refs', match: { keys: [pullRequestRefKind] }, run: scan })),
    whenLoaded(contribute(leftoversReap).impl({ name: 'pull-request-refs', match: { keys: [pullRequestRefKind] }, run: reap })),
  ]

  return { targetOf, fetch, leftovers }
}
