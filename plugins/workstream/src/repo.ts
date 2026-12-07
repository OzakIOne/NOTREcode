import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { WorkstreamFailure } from './contracts.ts'
import type { LandedRevision } from './recap.ts'

/**
 * What the workstream plugin reads from a jj repository: the markdown under the work roots, at a revision or in the
 * working copy, and the descriptions of landed revisions. `vcs.log` and `vcs.show` give first lines and changed paths,
 * not whole descriptions of many revisions nor file contents at a revision, so this reads jj itself, read-only.
 */

interface MarkdownSource {
  readonly path: string
  readonly text: string
}

const fieldSeparator = '\u001f'
const recordSeparator = '\u001e'

const jj = (input: { readonly root: string; readonly args: ReadonlyArray<string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('jj', ['--no-pager', '--color=never', '--ignore-working-copy', ...input.args], {
          cwd: input.root,
          stdin: 'ignore',
          forceKillAfter: '1 second',
        }),
      )
      // Drain both pipes before the exit code: a full pipe would block the child.
      const [stdout, stderr] = yield* Effect.all(
        [Stream.decodeText(handle.stdout).pipe(Stream.mkString), Stream.decodeText(handle.stderr).pipe(Stream.mkString)],
        {
          concurrency: 2,
        },
      )
      const exitCode = Number(yield* handle.exitCode)
      if (exitCode !== 0)
        return yield* new WorkstreamFailure({
          message: `jj ${input.args[0] ?? ''} failed: ${stderr.trim().split('\n')[0] ?? ''}`,
          hint: hintFor(input.root),
        })
      return stdout
    }),
  ).pipe(
    Effect.catchTag('PlatformError', error => Effect.fail(new WorkstreamFailure({ message: `jj could not run: ${error.message}`, hint: hintFor(input.root) }))),
    Effect.withSpan('workstream jj', { attributes: { command: input.args[0] ?? '' } }),
  )

const hintFor = (root: string) => `Check that \`jj\` is installed and that ${root} is inside a jj repository (\`jj root\`), or pass --root <repository>.`

const isMarkdownUnder = (roots: ReadonlyArray<string>) => (path: string) =>
  path.endsWith('.md') && roots.some(root => path === root || path.startsWith(`${root}/`))

/** The markdown files under `roots` at a revision, sorted by path. */
const filesAt = Effect.fn('workstream files read')(function* (input: {
  readonly root: string
  readonly revision: string
  readonly roots: ReadonlyArray<string>
}) {
  const listed = yield* jj({ root: input.root, args: ['file', 'list', '-r', input.revision, ...input.roots.map(each => `root:${JSON.stringify(each)}`)] })
  const paths = listed.split('\n').filter(isMarkdownUnder(input.roots)).sort()
  return yield* Effect.forEach(
    paths,
    path => Effect.map(jj({ root: input.root, args: ['file', 'show', '-r', input.revision, `root-file:${JSON.stringify(path)}`] }), text => ({ path, text })),
    {
      concurrency: 4,
    },
  )
})

/** The markdown files under `roots` as the working copy holds them, sorted by path (what `plans:check` reads). */
const workingFiles = Effect.fn('workstream working files read')(
  function* (input: { readonly root: string; readonly roots: ReadonlyArray<string> }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found: Array<MarkdownSource> = []
    for (const each of input.roots) {
      const directory = path.join(input.root, each)
      if (!(yield* fs.exists(directory))) continue
      for (const entry of yield* fs.readDirectory(directory, { recursive: true })) {
        const relative = path.join(each, entry).split(path.sep).join('/')
        if (relative.endsWith('.md')) found.push({ path: relative, text: yield* fs.readFileString(path.join(input.root, relative)) })
      }
    }
    return found.sort((left, right) => (left.path < right.path ? -1 : 1))
  },
  (effect, input) =>
    Effect.mapError(effect, error => new WorkstreamFailure({ message: `the work files could not be read: ${error.message}`, hint: hintFor(input.root) })),
)

const revisionsOf = (output: string, window: ReadonlySet<string>): ReadonlyArray<LandedRevision> =>
  output
    .split(recordSeparator)
    .filter(record => record.trim().length > 0)
    .map(record => {
      const [change = '', commit = '', ...description] = record.replace(/^\n/u, '').split(fieldSeparator)
      return { change, commit, description: description.join(fieldSeparator), inWindow: window.has(commit) }
    })

const template = `change_id ++ "\\x1f" ++ commit_id ++ "\\x1f" ++ description ++ "\\x1e"`

/**
 * The revisions a recap folds, oldest first: every revision reachable from `to` that carries a link or a revert line,
 * plus every revision in `from..to` (the window, where an unlinked one is reported unattributed).
 */
const history = Effect.fn('workstream history read')(function* (input: { readonly root: string; readonly from: string; readonly to: string }) {
  const ancestor = yield* jj({ root: input.root, args: ['log', '--no-graph', '-r', `(${input.from}) & ::(${input.to})`, '-T', 'commit_id ++ "\\n"'] })
  if (ancestor.trim().length === 0)
    return yield* new WorkstreamFailure({
      message: `${input.from} is not an ancestor of ${input.to}`,
      hint: 'Pass a `from` revision on the line of `to` (an older tag or main commit).',
    })
  const windowed = yield* jj({ root: input.root, args: ['log', '--no-graph', '-r', `(${input.from})..(${input.to})`, '-T', 'commit_id ++ "\\n"'] })
  const window = new Set(windowed.split('\n').filter(line => line.length > 0))
  const linked = `(::(${input.to}) & (description(substring:"Work-") | description(substring:"This reverts commit"))) | ((${input.from})..(${input.to}))`
  const output = yield* jj({ root: input.root, args: ['log', '--no-graph', '--reversed', '-r', linked, '-T', template] })
  return revisionsOf(output, window)
})

/** The descriptions of the revisions between `base` and the working copy: what a landing would add. */
const pending = (input: { readonly root: string; readonly revset: string }) =>
  Effect.map(jj({ root: input.root, args: ['log', '--no-graph', '--reversed', '-r', input.revset, '-T', template] }), output =>
    revisionsOf(output, new Set()).map(each => ({ commit: each.commit, description: each.description })),
  )

/** The commit a revision names, so a stored recap says exactly which tips it read. */
const commitOf = (input: { readonly root: string; readonly revision: string }) =>
  Effect.map(jj({ root: input.root, args: ['log', '--no-graph', '-r', input.revision, '-T', 'commit_id'] }), output => output.trim())

/**
 * Which of these revisions are ancestors of `trunk()`: the proof a `landed` ask claims. A rebased or reverted commit
 * drops out, so the next check says so instead of trusting the line.
 */
const ancestors = Effect.fn('workstream ancestors read')(function* (input: { readonly root: string; readonly revisions: ReadonlyArray<string> }) {
  const revisions = [...new Set(input.revisions)]
  if (revisions.length === 0) return new Set<string>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const present = yield* fs
    .exists(path.join(input.root, '.jj'))
    .pipe(Effect.mapError(error => new WorkstreamFailure({ message: `the repository could not be read: ${error.message}`, hint: hintFor(input.root) })))
  if (!present) return new Set<string>()
  const output = yield* jj({
    root: input.root,
    args: ['log', '--no-graph', '-r', `::trunk() & (${revisions.join(' | ')})`, '-T', 'commit_id ++ "\\n"'],
  })
  const commits = output.split('\n').filter(line => line.length > 0)
  return new Set(revisions.filter(rev => commits.some(commit => commit.startsWith(rev))))
})

/** The commit time of each revision, in ms: what makes an ask's `built` or `landed` age measurable. */
const commitTimes = Effect.fn('workstream commit times read')(function* (input: { readonly root: string; readonly revisions: ReadonlyArray<string> }) {
  const revisions = [...new Set(input.revisions)]
  if (revisions.length === 0) return []
  const output = yield* jj({
    root: input.root,
    args: ['log', '--no-graph', '-r', `(${revisions.join(' | ')})`, '-T', `commit_id ++ "\\x1f" ++ committer.timestamp().format("%s") ++ "\\x1e"`],
  })
  return output
    .split(recordSeparator)
    .filter(record => record.trim().length > 0)
    .flatMap(record => {
      const [commit = '', seconds = ''] = record.split(fieldSeparator)
      const full = revisions.find(rev => commit.startsWith(rev))
      return full === undefined ? [] : [{ id: full, at: Number(seconds) * 1000 }]
    })
})

export const WorkstreamRepo = { filesAt, workingFiles, history, pending, commitOf, ancestors, commitTimes }
