import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { type InvokeError } from '@notrecode/kernel/errors'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { orNoFolder, shellRun, workspaceRoot, type WorkspaceRootMissing } from '@notrecode/tools-core/contracts'
import { Effect, type FileSystem, type Path, type PlatformError } from 'effect'

/**
 * A destructive git command in a colocated jj checkout is refused before `shell.run` spawns it, which is a different
 * mechanism from the Git ref hooks `plans/31-deferred.md` rejected: a hook fires once `reset` has already rewritten the
 * files, while this looks at the command text first.
 *
 * A colocated checkout (`jj git init --colocate`) keeps `.git` beside `.jj`, both writing the same working copy. Git
 * changes it behind jj's back, so the file jj recorded as the parent of the working copy is no longer what is on disk,
 * and `jj undo` — which restores jj's own operation log — cannot bring the content back. jj's own commands are
 * reversible the same way, so the refusal names them.
 */

/** How a command line is cut into the commands it runs: a pipeline, a list, a subshell keep their own segments. */
const separators = /&&|\|\||;|\||\n/u

/** The wrappers a command starts with before the real one: they change nothing about which program runs. */
const wrappers = new Set(['sudo', 'command', 'exec', 'env'])

/** `NAME=value`, exported for one command: dropped before the program name is read. */
const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/u

/** git's global options that take the next token as their argument. */
const optionsWithArgument = new Set(['-C', '-c'])

/** The program name, whether the segment spells it with a path or not (`/usr/bin/git`). */
const programOf = (token: string): string => token.split(/[\\/]/u).at(-1) ?? token

/** A single-letter cluster such as `-fdx`: `clean` counts the `f` in it as force. */
const clusterOf = (token: string): string | undefined => (/^-[A-Za-z]+$/u.test(token) ? token.slice(1) : undefined)

/** Whether the subcommand and its arguments change files or the index in a way jj cannot undo. */
const destructive = (subcommand: string, args: ReadonlyArray<string>): boolean => {
  switch (subcommand) {
    // `--soft` moves the branch only; every other mode rewrites the index or the working copy.
    case 'reset':
      return !args.includes('--soft')
    // `-b`/`--branch` creates a branch instead of touching a file.
    case 'checkout':
      return args.some(argument => argument === '--' || argument === '.' || argument === '-f' || argument === '--force' || argument === '-p')
    case 'restore':
    case 'rm':
      return true
    case 'clean':
      return args.some(argument => argument === '--force' || clusterOf(argument)?.includes('f') === true)
    case 'stash':
      return args[0] !== 'list' && args[0] !== 'show'
    case 'switch':
      return args.some(argument => argument === '-f' || argument === '--force' || argument === '--discard-changes')
    // `-u` writes the index and the working copy.
    case 'read-tree':
      return args.some(argument => argument === '-u' || argument === '--reset')
    default:
      return false
  }
}

/**
 * The command-line segment that would change files or the index of the checkout it runs in, or `undefined` when the
 * command cannot — cut to 120 characters, so a refusal can quote it without quoting a whole script.
 *
 * The reading is textual: the line is split on `&&`, `||`, `;`, `|` and newlines, each segment on whitespace, and the
 * leading `NAME=value` tokens and `sudo`/`command`/`exec`/`env` wrappers dropped. A segment whose first token does not
 * end in `git` (so `legit`, `gitk` and `echo "git reset --hard"` are not it), then git's global options, then a
 * subcommand from the table above is the one. A command that reaches another directory through `cd` or `git -C` inside
 * one line is judged by where the segment names it, so `cd other && git reset --hard` is the limit of this reading.
 */
export const destructiveGitOf = (command: string): string | undefined => {
  for (const raw of command.split(separators)) {
    const segment = raw.trim()
    if (segment === '') continue
    const tokens = segment.split(/\s+/u).filter(token => token !== '')
    // Wrappers and assignments alternate: `sudo NAME=value env git …` starts its program at the same place as `git …`.
    while (tokens.length > 0) {
      const first = tokens[0]
      if (first !== undefined && (wrappers.has(first) || assignment.test(first))) tokens.shift()
      else break
    }
    const [program, ...rest] = tokens
    if (program === undefined || programOf(program) !== 'git') continue
    let index = 0
    while (index < rest.length) {
      const option = rest[index]
      if (option === undefined) break
      if (optionsWithArgument.has(option)) {
        index += 2
        continue
      }
      // `--git-dir=…`, `--work-tree=…`, `--no-pager`, `--literal-pathspecs`, and `-P` name nothing git should run.
      if (option.startsWith('--') || option === '-P') {
        index += 1
        continue
      }
      break
    }
    const subcommand = rest[index]
    if (subcommand === undefined) continue
    if (destructive(subcommand, rest.slice(index + 1))) return segment.slice(0, 120)
  }
  return undefined
}

/** The refusal: the segment, why jj cannot undo it, and the reversible jj commands that do the same thing. */
const refusal = (segment: string): string =>
  `\`${segment}\` would change files or the index of a colocated jj checkout, where jj cannot undo it. Use jj instead: \`jj restore <paths>\` or \`jj abandon\` to drop changes, \`jj new <rev>\` to move, \`jj undo\` to step back; each is reversible with \`jj op log\`.`

/** A guard that could not look at the disk still refuses: the command did not run, and the way out is the same. */
const unchecked = (message: string): string =>
  `the git guard could not check where this command runs (${message}); nothing ran. Run the jj equivalent instead (jj restore, jj abandon, jj new).`

/**
 * What a failure says, whichever error it is: a platform error, a kernel input error and the missing root of a thread
 * with no folder carry a message, and one that carries none is named by its tag rather than printed as an empty pair of
 * parentheses.
 */
const describeFailure = (failure: InvokeError | PlatformError.PlatformError | WorkspaceRootMissing): string =>
  failure.message === '' ? failure._tag : failure.message

export interface GitGuardOptions {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
}

/**
 * The `shell.run` guard that refuses a destructive git command in a colocated jj checkout. It is not configurable: the
 * refusal always names the reversible command, because the alternative — a setting that lets an agent lose work jj
 * cannot recover — has no default that would be safe.
 */
export const gitGuardContributions = (options: GitGuardOptions) => {
  /**
   * Whether `dir` sits in a checkout with a `.jj` and a `.git` at the same level: the first `.jj` walking up, and
   * whether that directory holds a `.git` too. A secondary jj workspace (`jj workspace add`) has no `.git` of its own,
   * so git fails there by itself and nothing is guarded.
   */
  const colocatedAt = (dir: string) =>
    Effect.gen(function* () {
      let current = dir
      while (true) {
        if (yield* options.fs.exists(options.path.join(current, '.jj'))) return yield* options.fs.exists(options.path.join(current, '.git'))
        const parent = options.path.dirname(current)
        if (parent === current) return false
        current = parent
      }
    })

  const guard = (input: { readonly command: string; readonly cwd?: string | undefined }) =>
    Effect.gen(function* () {
      const segment = destructiveGitOf(input.command)
      if (segment === undefined) return Verdict.allow
      const kernel = yield* Kernel
      const root = yield* kernel.invoke(workspaceRoot, {})

      return (yield* colocatedAt(options.path.resolve(root.root, input.cwd ?? '.'))) ? Verdict.deny(refusal(segment)) : Verdict.allow
    }).pipe(
      Effect.catch(failure => Effect.succeed(Verdict.deny(unchecked(describeFailure(failure))))),
      // A thread with no folder has no checkout to look at, and its root dies: nothing runs, as when the check fails.
      orNoFolder(defect => Effect.succeed(Verdict.deny(unchecked(describeFailure(defect))))),
    )

  return [
    whenLoaded(
      contribute(shellRun).admit({
        name: 'colocated-git-guard',
        guard,
      }),
    ),
  ]
}
