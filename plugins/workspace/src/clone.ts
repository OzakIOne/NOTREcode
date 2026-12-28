import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { projectsAdd, projectsBrowse } from '@notrecode/threads/projects'
import { Duration, Effect, type FileSystem, Option, type Path, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import {
  CloneFailed,
  type CloneProgress,
  type CloneStage,
  type CloneVcs,
  cloneSourceOf,
  invalidCloneSource,
  projectsClone,
  projectsCloneProgress,
} from './clone-contracts.ts'

export interface CloneDependencies {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly jjCommand: string
  readonly gitCommand: string
  readonly environment: Readonly<Record<string, string | undefined>>
  /** A clone still running after this long is killed and its folder removed. */
  readonly timeoutMs: number
}

/** git's progress words → the stage the dialog names; anything else keeps the stage it had. */
const stages: ReadonlyArray<readonly [string, CloneStage]> = [
  ['Counting objects', 'counting'],
  ['Compressing objects', 'compressing'],
  ['Receiving objects', 'receiving'],
  ['Resolving deltas', 'resolving'],
  ['Updating files', 'checkout'],
]

/** One `git clone --progress` line (`Receiving objects:  45% (450/1000), 1.2 MiB | 2 MiB/s`) as a stage and its percent. */
const progressOf = (line: string): CloneProgress | undefined => {
  const stage = stages.find(([words]) => line.includes(words))?.[1]
  if (stage === undefined) return undefined
  const percent = /(\d{1,3})%/u.exec(line)?.[1]
  return { stage, percent: percent === undefined ? null : Math.min(100, Number(percent)) }
}

/** The last stderr lines, for the failure: git's and jj's own words say what went wrong (auth, not found, network). */
const tail = (lines: ReadonlyArray<string>) =>
  lines
    .filter(line => progressOf(line) === undefined && line.trim() !== '')
    .slice(-4)
    .join('\n')
    .slice(0, 800)

const hintFor = (stderr: string, source: string) => {
  if (/authentication|could not read username|permission denied|403|terminal prompts disabled/iu.test(stderr))
    return `The server refused to read ${source}: sign in on the machine that clones (\`gh auth login\`, or an SSH key and a git@ URL), then clone again.`
  if (/not found|does not exist|repository .* not found|404/iu.test(stderr)) return `Check the address: ${source} names no repository this machine can read.`
  if (/could not resolve host|network|timed out|connection refused/iu.test(stderr)) return 'Check the network of the machine that clones, then clone again.'
  return 'Read the message above, then clone again; `git clone <url>` in a terminal on that machine shows the same.'
}

/**
 * `projects.clone`: the clone runs in its own process (never a shell), reports git's progress into a map keyed by the
 * requested destination, and is followed by `projects.add`. `projects.browse` vets the parent folder first, so a remote
 * caller clones only where it may browse.
 */
export const cloneContributions = (deps: CloneDependencies) => {
  const running = new Map<string, CloneProgress>()

  const report = (key: string, progress: CloneProgress) => Effect.sync(() => void running.set(key, progress))

  const run = (input: { readonly url: string; readonly destination: string; readonly vcs: CloneVcs; readonly key: string; readonly source: string }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const [command, args] =
          input.vcs === 'jj'
            ? [deps.jjCommand, ['git', 'clone', '--colocate', '--', input.url, input.destination]]
            : [deps.gitCommand, ['clone', '--progress', '--', input.url, input.destination]]
        const handle = yield* deps.spawner.spawn(
          ChildProcess.make(command, args, {
            cwd: deps.path.dirname(input.destination),
            // A private repository fails with its message instead of waiting on a password prompt nobody sees.
            env: { ...deps.environment, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: deps.environment.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes' },
            extendEnv: true,
            stdin: 'ignore',
            forceKillAfter: '1 second',
          }),
        )
        const lines: Array<string> = []
        const readErr = handle.stderr.pipe(
          Stream.decodeText(),
          Stream.map(text => text.split(/[\r\n]+/u)),
          Stream.flattenIterable,
          Stream.runForEach(line =>
            Effect.gen(function* () {
              lines.push(line)
              if (lines.length > 200) lines.shift()
              const progress = progressOf(line)
              if (progress !== undefined) yield* report(input.key, progress)
            }),
          ),
        )
        const [exitCode] = yield* Effect.all([handle.exitCode, readErr, handle.stdout.pipe(Stream.runDrain)], { concurrency: 'unbounded' })

        return { exitCode: Number(exitCode), stderr: tail(lines) }
      }),
    ).pipe(
      Effect.catch(error =>
        Effect.gen(function* () {
          if (input.vcs === 'git' && error.reason._tag === 'NotFound') {
            const managers = [
              ['/usr/bin/apt-get', 'sudo apt-get install git'],
              ['/usr/bin/pacman', 'sudo pacman -S git'],
              ['/usr/bin/dnf', 'sudo dnf install git'],
              ['/opt/homebrew/bin/brew', 'brew install git'],
              ['/usr/local/bin/brew', 'brew install git'],
              ['/System/Library/CoreServices', 'xcode-select --install'],
              ['/run/current-system/sw/bin/nix', 'nix profile install nixpkgs#git'],
            ] as const
            let install = deps.path.sep === '\\' ? 'winget install --id Git.Git' : ''
            for (const [file, command] of managers) {
              if (yield* deps.fs.exists(file).pipe(Effect.orElseSucceed(() => false))) {
                install = command
                break
              }
            }
            return yield* new CloneFailed({
              source: input.source,
              message: install ? `Git is missing. Run on that machine: ${install}` : 'Git is missing.',
              hint: 'After installing Git, check again to clone.',
            })
          }
          return yield* new CloneFailed({
            source: input.source,
            message: `${input.vcs === 'jj' ? deps.jjCommand : deps.gitCommand} could not start: ${error.message}`,
            hint: input.vcs === 'jj' ? 'Install jj on that machine, or clone with git.' : 'Check that git can run on that machine.',
          })
        }),
      ),
      Effect.timeoutOption(Duration.millis(deps.timeoutMs)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new CloneFailed({
                source: input.source,
                message: `the clone did not finish within ${Math.round(deps.timeoutMs / 60_000)} minutes`,
                hint: 'Clone it in a terminal on that machine, then add the folder as a project (`notre projects add <dir>`, Browse folders… in the picker).',
              }),
            ),
          onSome: Effect.succeed,
        }),
      ),
      Effect.flatMap(result =>
        result.exitCode === 0
          ? Effect.void
          : Effect.fail(
              new CloneFailed({
                source: input.source,
                message: result.stderr === '' ? `the clone exited with code ${String(result.exitCode)}` : result.stderr,
                hint: hintFor(result.stderr, input.source),
              }),
            ),
      ),
      Effect.withSpan('project clone', { attributes: { vcs: input.vcs } }),
    )

  const clone = (input: typeof projectsClone.input.Type) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      if (input.source.trimStart().startsWith('-'))
        return yield* new CloneFailed({ source: input.source, message: invalidCloneSource, hint: 'Paste a repository URL or owner/repository.' })
      const source = cloneSourceOf(input.source)
      const typed = input.destination.replace(/\/+$/u, '')
      const name = deps.path.basename(typed)
      if (name === '' || name === '~' || name === '.' || name === '..')
        return yield* new CloneFailed({
          source: input.source,
          message: `${input.destination} names no new folder`,
          hint: 'End the destination with the folder to create, like <home>/dev/my-app.',
        })
      // The parent is read the way the picker reads it: `~` expanded, checked to exist, refused outside a remote caller's projects.
      const parent = yield* kernel.invoke(projectsBrowse, { path: `${deps.path.dirname(typed)}/` })
      const destination = deps.path.join(parent.directory, name)
      if (yield* deps.fs.exists(destination).pipe(Effect.orElseSucceed(() => true)))
        return yield* new CloneFailed({
          source: input.source,
          message: `${destination} already exists`,
          hint: `Pick a folder name that does not exist yet, or add the existing one as a project: \`notre projects add ${destination}\` (Browse folders… in the picker).`,
        })
      if (running.has(input.destination))
        return yield* new CloneFailed({ source: input.source, message: `a clone into ${destination} is already running`, hint: 'Wait for it to finish.' })
      yield* report(input.destination, { stage: 'connecting', percent: null })
      const cloned = yield* run({ url: source.url, destination, vcs: input.vcs, key: input.destination, source: input.source }).pipe(
        // A failed or interrupted clone leaves no half-written folder that would refuse the next attempt.
        Effect.onError(() => deps.fs.remove(destination, { recursive: true, force: true }).pipe(Effect.ignore)),
        Effect.andThen(report(input.destination, { stage: 'adding', percent: null })),
        Effect.andThen(kernel.invoke(projectsAdd, { path: destination })),
        Effect.ensuring(Effect.sync(() => running.delete(input.destination))),
      )

      return { project: cloned, url: source.url, vcs: input.vcs }
    })

  return [
    contribute(projectsClone).impl({ name: 'clone', strength: 'default', run: clone }),
    contribute(projectsCloneProgress).impl({
      name: 'clone',
      strength: 'default',
      run: input => Effect.sync(() => ({ progress: running.get(input.destination) ?? null })),
    }),
  ]
}
