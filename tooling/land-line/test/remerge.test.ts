import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream, type PlatformError } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `remerge.ts` on a real scratch jj repository with a bare origin: a pull request's merge made on a main that has since
 * moved, our corrections above it, and the verdicts — remade on the newest main with the corrections on top in order,
 * keeping a conflict resolved in the old merge and a hand edit made in it, leaving the old commits and their bookmark as
 * they were, refused for a text with no `Pull-Request:` line, and stopped on a conflict with the base with the file and
 * the new merge's change id named.
 */
const timeout = 120_000

const exec = (input: { readonly command: string; readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, stdin: 'ignore', extendEnv: true }),
      )
      const [exitCode, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )

      return { exitCode: Number(exitCode), stdout: stdout.trim(), stderr: stderr.trim() }
    }),
  )

const run = (input: Parameters<typeof exec>[0], label: string) =>
  Effect.flatMap(exec(input), result =>
    result.exitCode === 0 ? Effect.succeed(result.stdout) : Effect.die(new Error(`${label} exited ${result.exitCode}: ${result.stdout} ${result.stderr}`)),
  )

const linesOf = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')

interface Scratch {
  readonly root: string
  readonly repo: string
  readonly env: Record<string, string>
  /** The commit the git checkout started at: main's first commit. */
  readonly base: string
  readonly jj: (...args: ReadonlyArray<string>) => Effect.Effect<string, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner>
  readonly write: (file: string, text: string) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path>
  readonly id: (revision: string) => Effect.Effect<string, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner>
  readonly change: (revision: string) => Effect.Effect<string, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner>
  readonly parents: (revision: string) => Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner>
  readonly description: (revision: string) => Effect.Effect<string, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner>
  readonly show: (revision: string, file: string) => Effect.Effect<string, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner>
  readonly push: (bookmark: string) => Effect.Effect<string, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner>
}

/** A jj workspace on a bare origin, its main at one git commit the fixture's own line starts from. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-remerge-' })
  const origin = path.join(root, 'origin.git')
  const repo = path.join(root, 'land')
  const configFile = path.join(root, 'jj.toml')
  yield* fs.writeFileString(configFile, '[user]\nname = "Remerge Test"\nemail = "remerge@example.invalid"\n')
  const env = { JJ_CONFIG: configFile }
  yield* run({ command: 'git', args: ['init', '-q', '--bare', origin], cwd: root, env }, 'git init --bare')
  yield* run({ command: 'git', args: ['init', '-q', repo], cwd: root, env }, 'git init')
  yield* run({ command: 'git', args: ['-C', repo, 'config', 'user.name', 'Remerge Test'], cwd: root, env }, 'git config name')
  yield* run({ command: 'git', args: ['-C', repo, 'config', 'user.email', 'remerge@example.invalid'], cwd: root, env }, 'git config email')
  yield* fs.makeDirectory(path.join(repo, 'src'), { recursive: true })
  yield* fs.writeFileString(path.join(repo, 'src/a.ts'), 'export const a = 1\n')
  yield* run({ command: 'git', args: ['-C', repo, 'add', '-A'], cwd: root, env }, 'git add')
  yield* run({ command: 'git', args: ['-C', repo, 'commit', '-qm', 'base'], cwd: root, env }, 'git commit')
  const base = yield* run({ command: 'git', args: ['-C', repo, 'rev-parse', 'HEAD'], cwd: root, env }, 'git rev-parse')
  yield* run({ command: 'jj', args: ['--no-pager', '--color', 'never', 'git', 'init', '--colocate', repo], cwd: root, env }, 'jj git init')
  const jj = (...args: ReadonlyArray<string>) =>
    Effect.map(run({ command: 'jj', args: ['--no-pager', '--color', 'never', '-R', repo, ...args], cwd: repo, env }, `jj ${args.join(' ')}`), out => out.trim())
  yield* jj('git', 'remote', 'add', 'origin', origin)
  const write = (file: string, text: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(path.join(repo, file)), { recursive: true })
      yield* fs.writeFileString(path.join(repo, file), text)
    })
  const id = (revision: string) => jj('log', '-r', revision, '--no-graph', '-T', 'commit_id')
  const change = (revision: string) => jj('log', '-r', revision, '--no-graph', '-T', 'change_id')
  const parents = (revision: string) => Effect.map(jj('log', '-r', revision, '--no-graph', '-T', 'parents.map(|p| p.commit_id() ++ "\\n")'), linesOf)
  const description = (revision: string) => jj('log', '-r', revision, '--no-graph', '-T', 'description')
  const show = (revision: string, file: string) => jj('file', 'show', '-r', revision, file)
  const push = (bookmark: string) => jj('git', 'push', '--remote', 'origin', '--bookmark', bookmark)

  return { root, repo, env, base, jj, write, id, change, parents, description, show, push } satisfies Scratch
})

interface LineSpec {
  /** What the pull request's own head changes, on top of main's first commit. */
  readonly pullRequest: ReadonlyArray<readonly [string, string]>
  /** What main's first move changes, before the merge is made (`main.txt` when not given). */
  readonly mainBefore?: ReadonlyArray<readonly [string, string]> | undefined
  /** What the merge commit itself changes: a conflict resolved in it, or a hand edit. */
  readonly inMerge?: ReadonlyArray<readonly [string, string]> | undefined
  /** What main changes after the merge was made, under it. */
  readonly mainAfter: ReadonlyArray<readonly [string, string]>
  /** The merge's whole text, given the head its mark must name. */
  readonly mergeText: (head: string) => string
  /** Our corrections above the merge, in order. */
  readonly corrections?: ReadonlyArray<readonly [string, string]> | undefined
}

interface Line {
  readonly scratch: Scratch
  readonly head: string
  /** The main the merge was made on, and the one that moved past it. */
  readonly oldMain: string
  readonly newMain: string
  readonly merge: string
  readonly text: string
  readonly corrections: ReadonlyArray<{ readonly commit: string; readonly change: string }>
  /** The line's tip: the merge, or the last correction above it. */
  readonly tip: string
}

/** Main moves once, a pull request's head is taken onto it as a merge, corrections go above it, then main moves again. */
const line = (scratch: Scratch, spec: LineSpec) =>
  Effect.gen(function* () {
    yield* scratch.jj('bookmark', 'set', 'main', '-r', scratch.base)
    yield* scratch.push('main')
    yield* scratch.jj('new', scratch.base)
    for (const [file, text] of spec.pullRequest) yield* scratch.write(file, text)
    yield* scratch.jj('commit', '-m', 'feat: the pull request')
    const head = yield* scratch.id('@-')
    yield* scratch.jj('new', scratch.base)
    for (const [file, text] of spec.mainBefore ?? [['main.txt', 'main\n']]) yield* scratch.write(file, text)
    yield* scratch.jj('commit', '-m', 'main moves')
    const oldMain = yield* scratch.id('@-')
    yield* scratch.jj('bookmark', 'set', 'main', '-r', oldMain)
    yield* scratch.push('main')
    // the shape the lander accepts: main first, the pull request's own head second
    yield* scratch.jj('new', oldMain, head)
    for (const [file, text] of spec.inMerge ?? []) yield* scratch.write(file, text)
    yield* scratch.jj('commit', '-m', spec.mergeText(head))
    const merge = yield* scratch.id('@-')
    const corrections: Array<{ commit: string; change: string }> = []
    for (const [index, [file, text]] of (spec.corrections ?? []).entries()) {
      yield* scratch.write(file, text)
      yield* scratch.jj('commit', '-m', `fix: correction ${String(index + 1)}`)
      corrections.push({ commit: yield* scratch.id('@-'), change: yield* scratch.change('@-') })
    }
    yield* scratch.jj('new', oldMain)
    for (const [file, text] of spec.mainAfter) yield* scratch.write(file, text)
    yield* scratch.jj('commit', '-m', 'main moves again')
    const newMain = yield* scratch.id('@-')
    yield* scratch.jj('bookmark', 'set', 'main', '-r', newMain)
    yield* scratch.push('main')
    yield* scratch.jj('git', 'fetch')
    const last = corrections[corrections.length - 1]

    return { scratch, head, oldMain, newMain, merge, text: spec.mergeText(head), corrections, tip: last?.commit ?? merge } satisfies Line
  })

const script = Effect.gen(function* () {
  const path = yield* Path.Path

  return path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)), 'tooling/land-line/remerge.ts')
})

const remerge = (input: { readonly scratch: Scratch; readonly tip: string }) =>
  Effect.gen(function* () {
    const file = yield* script

    return yield* exec({ command: process.execPath, args: [file, input.tip, '--repo', input.scratch.repo], cwd: input.scratch.root, env: input.scratch.env })
  })

const said = (result: { readonly stdout: string; readonly stderr: string }) => `${result.stdout}\n${result.stderr}`

const commitId = /^[0-9a-f]{40,}$/u

describe.concurrent('remerge.ts', () => {
  it.effect(
    'remakes the merge on the newest main and keeps the corrections above it, in order',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* scratch
          const l = yield* line(s, {
            pullRequest: [['pr.txt', 'the pull request\n']],
            mainAfter: [['moved.txt', 'main moved again\n']],
            mergeText: head => `Merge the reviewed pull request\n\nPull-Request: #12 at ${head}`,
            corrections: [
              ['first.txt', 'first correction\n'],
              ['second.txt', 'second correction\n'],
            ],
          })

          const result = yield* remerge({ scratch: s, tip: l.tip })
          assert.strictEqual(result.exitCode, 0, said(result))
          const printed = linesOf(result.stdout)
          const newTip = printed.find(line => commitId.test(line)) ?? ''
          const enqueue = printed.find(line => line.includes('landq.sh') && line.includes('enqueue')) ?? ''
          assert.ok(commitId.test(newTip), said(result))
          assert.ok(enqueue !== '', said(result))
          assert.ok(printed.indexOf(newTip) < printed.indexOf(enqueue), said(result))

          const newMerge = yield* s.id(`merges() & (main@origin..${newTip})`)
          assert.ok(commitId.test(newMerge), newMerge)
          assert.deepStrictEqual(yield* s.parents(newMerge), [l.newMain, l.head])
          assert.strictEqual(yield* s.description(newMerge), yield* s.description(l.merge))

          const above = linesOf(yield* s.jj('log', '-r', `${newMerge}::${newTip} ~ ${newMerge}`, '--reversed', '--no-graph', '-T', 'commit_id ++ "\\n"'))
          assert.strictEqual(above.length, l.corrections.length, above.join(','))
          let onTop = newMerge
          for (const [index, correction] of l.corrections.entries()) {
            const copy = above[index] ?? ''
            assert.deepStrictEqual(yield* s.parents(copy), [onTop], `correction ${correction.commit} is out of order`)
            assert.strictEqual(yield* s.description(copy), yield* s.description(correction.commit))
            onTop = copy
          }
          assert.strictEqual(onTop, newTip)

          // the old merge and its parents are left as they are
          assert.deepStrictEqual(yield* s.parents(l.merge), [l.oldMain, l.head])
          assert.strictEqual(yield* s.description(l.merge), l.text)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'refuses a merge whose text carries no Pull-Request line and changes nothing',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* scratch
          const l = yield* line(s, {
            pullRequest: [['pr.txt', 'the pull request\n']],
            mainAfter: [['moved.txt', 'main moved again\n']],
            mergeText: () => 'Merge the reviewed pull request',
            corrections: [['first.txt', 'first correction\n']],
          })
          const before = yield* s.jj('log', '-r', 'all()', '--no-graph', '-T', 'commit_id ++ "\\n"')

          const result = yield* remerge({ scratch: s, tip: l.tip })
          assert.notStrictEqual(result.exitCode, 0, said(result))
          assert.ok(said(result).includes('Pull-Request'), said(result))
          assert.ok(said(result).includes(l.merge.slice(0, 12)), said(result))

          const after = yield* s.jj('log', '-r', 'all()', '--no-graph', '-T', 'commit_id ++ "\\n"')
          assert.deepStrictEqual(linesOf(after), linesOf(before))
          assert.deepStrictEqual(yield* s.parents(l.merge), [l.oldMain, l.head])
          assert.strictEqual(yield* s.id(l.tip), l.tip)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'stops on a conflict with the base, naming the file and the new merge, and leaves the old commits as they are',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* scratch
          const l = yield* line(s, {
            pullRequest: [['src/a.ts', 'export const a = 2\n']],
            mainAfter: [['src/a.ts', 'export const a = 3\n']],
            mergeText: head => `Merge the reviewed pull request\n\nPull-Request: #12 at ${head}`,
            corrections: [['first.txt', 'first correction\n']],
          })

          const result = yield* remerge({ scratch: s, tip: l.tip })
          assert.notStrictEqual(result.exitCode, 0, said(result))
          assert.ok(said(result).includes('CONFLICTS'), said(result))
          assert.ok(said(result).includes('src/a.ts'), said(result))
          const conflicted = linesOf(yield* s.jj('log', '-r', 'merges() & conflicts() & main@origin::', '--no-graph', '-T', 'change_id.short()'))
          assert.strictEqual(conflicted.length, 1, conflicted.join(','))
          assert.ok(said(result).includes(conflicted[0] ?? ''), said(result))

          // the old commits are untouched: same ids, same parents, same text
          assert.strictEqual(yield* s.id(l.merge), l.merge)
          assert.deepStrictEqual(yield* s.parents(l.merge), [l.oldMain, l.head])
          assert.strictEqual(yield* s.description(l.merge), l.text)
          assert.strictEqual(yield* s.id(l.tip), l.tip)
          assert.deepStrictEqual(yield* s.parents(l.tip), [l.merge])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'keeps a conflict the old merge resolved, with no new conflict',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* scratch
          const l = yield* line(s, {
            mainBefore: [['src/a.ts', 'export const a = 3\n']],
            pullRequest: [['src/a.ts', 'export const a = 2\n']],
            inMerge: [['src/a.ts', 'export const a = 5\n']],
            mainAfter: [['moved.txt', 'main moved again\n']],
            mergeText: head => `Merge the reviewed pull request\n\nPull-Request: #12 at ${head}`,
            corrections: [['first.txt', 'first correction\n']],
          })

          const result = yield* remerge({ scratch: s, tip: l.tip })
          assert.strictEqual(result.exitCode, 0, said(result))
          const newTip = linesOf(result.stdout).find(line => commitId.test(line)) ?? ''
          assert.ok(commitId.test(newTip), said(result))
          assert.deepStrictEqual(linesOf(yield* s.jj('log', '-r', 'conflicts() & main@origin::', '--no-graph', '-T', 'commit_id ++ "\\n"')), [])
          assert.strictEqual(yield* s.show(newTip, 'src/a.ts'), 'export const a = 5')
          assert.strictEqual(yield* s.show(newTip, 'moved.txt'), 'main moved again')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'keeps a hand edit made in the old merge that conflicts with nothing',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* scratch
          const l = yield* line(s, {
            pullRequest: [['pr.txt', 'the pull request\n']],
            inMerge: [['hand.txt', 'made in the merge\n']],
            mainAfter: [['moved.txt', 'main moved again\n']],
            mergeText: head => `Merge the reviewed pull request\n\nPull-Request: #12 at ${head}`,
          })

          const result = yield* remerge({ scratch: s, tip: l.tip })
          assert.strictEqual(result.exitCode, 0, said(result))
          const newTip = linesOf(result.stdout).find(line => commitId.test(line)) ?? ''
          assert.deepStrictEqual(yield* s.parents(newTip), [l.newMain, l.head])
          assert.strictEqual(yield* s.show(newTip, 'hand.txt'), 'made in the merge')
          assert.strictEqual(yield* s.show(newTip, 'pr.txt'), 'the pull request')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'leaves the old commits and their bookmark as they were',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* scratch
          const l = yield* line(s, {
            pullRequest: [['pr.txt', 'the pull request\n']],
            mainAfter: [['moved.txt', 'main moved again\n']],
            mergeText: head => `Merge the reviewed pull request\n\nPull-Request: #12 at ${head}`,
            corrections: [
              ['first.txt', 'first correction\n'],
              ['second.txt', 'second correction\n'],
            ],
          })
          yield* s.jj('bookmark', 'set', 'pr-line', '-r', l.tip)
          const old = [l.merge, ...l.corrections.map(correction => correction.commit)]
          const before = yield* Effect.forEach(old, commit => Effect.all([s.parents(commit), s.description(commit)]))

          const result = yield* remerge({ scratch: s, tip: l.tip })
          assert.strictEqual(result.exitCode, 0, said(result))

          assert.strictEqual(yield* s.id('pr-line'), l.tip)
          const after = yield* Effect.forEach(old, commit => Effect.all([s.parents(commit), s.description(commit)]))
          assert.deepStrictEqual(after, before)
          for (const correction of l.corrections) assert.strictEqual(yield* s.change(correction.commit), correction.change)
          assert.deepStrictEqual(linesOf(yield* s.jj('log', '-r', 'divergent()', '--no-graph', '-T', 'commit_id ++ "\\n"')), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )
})
