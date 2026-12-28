#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@notrecode/host'
import { Console, Effect, FileSystem, Path, Runtime, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { GateCache } from '../gate-cache/cache.ts'
import { alwaysInputs } from '../gate-cache/inputs.ts'
import { requireInstalled } from '../install-check/missing-links.ts'
import { ChildEnd } from '../land/child-end.ts'
import { cacheInputsOf, type Generated, generated, isConflicted } from './generated.ts'
import { type CheckVerdict, verdictOf } from './verdict.ts'

const usage = `node tooling/regen/main.ts [--check] [--only <file|generator>]... [--root <dir>] [--no-cache]

Without a flag: run every generator. Each rewrites its files from source, leaves a current file alone, and replaces a
file holding conflict markers (git's <<<<<<< or jj's %%%%%%%/+++++++): a generated file is never merged by hand.
--check            run each generator's own check and, when one is out of date, fail naming the stale files (CI).
                   A generator is skipped while nothing its last green check read, nor a file it owns, has changed,
                   from the cache under node_modules/.cache/notrecode-gates
--only <file|gen>  only the generators owning <file> (or a directory of it), or named <gen>; repeatable
--root <dir>       regenerate into <dir> instead of this checkout (tests)
--no-cache         run every check, cached or not`

/** What decides a generator's answer without its check reading it, beside the files it owns. The rest of its key is what its last green check read. */
const always = [...alwaysInputs, 'tooling/regen/*.ts']

class RegenFailed extends Schema.TaggedError<RegenFailed>()('RegenFailed', { message: Schema.String, hint: Schema.String, code: Schema.optional(Schema.Int) }) {
  /** The code of a generator that crashed, so no caller takes it for an outdated file; the landing gate runs the step again when the host killed it. */
  override readonly [Runtime.errorExitCode] = this.code ?? 1
}

interface Arguments {
  readonly check: boolean
  readonly only: ReadonlyArray<string>
  readonly root: string | undefined
  readonly noCache: boolean
}

const parse = Effect.fn('regen parse')(function* (args: ReadonlyArray<string>) {
  const only: Array<string> = []
  let check = false
  let root: string | undefined
  let noCache = false
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]
    const value = () => {
      const next = args[++index]
      return next === undefined ? Effect.fail(new RegenFailed({ message: `${flag ?? ''} needs a value`, hint: usage })) : Effect.succeed(next)
    }
    switch (flag) {
      case '--':
        break
      case '--check':
        check = true
        break
      case '--no-cache':
        noCache = true
        break
      case '--only':
        only.push(yield* value())
        break
      case '--root':
        root = yield* value()
        break
      default:
        return yield* new RegenFailed({ message: `unknown argument ${flag ?? ''}`, hint: usage })
    }
  }

  return { check, only, root, noCache } satisfies Arguments
})

interface PathText {
  readonly file: string
  readonly text: string | undefined
  readonly conflicted: boolean
}

/** One generated tree as it is on disk: a missing file is `undefined`, and content holding markers is not a result. */
const readPaths = Effect.fn('paths read')(function* (options: { readonly root: string; readonly paths: ReadonlyArray<string> }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return yield* Effect.forEach(options.paths, file =>
    Effect.gen(function* () {
      const target = path.join(options.root, file)
      const text = (yield* fs.exists(target)) ? yield* fs.readFileString(target) : undefined

      return { file, text, conflicted: text !== undefined && isConflicted(text) } satisfies PathText
    }),
  )
})

/** Run a generator's argv: its own check or its rewrite, from the directory its files live in or from this checkout. */
const runCommand = (options: {
  readonly root: string
  readonly checkout: string
  readonly entry: Generated
  readonly argv: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>>
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const [program = '', ...args] = options.argv
      // A Node generator runs through the interpreter running this tool: a PATH lookup can stall under Nix shims.
      const executable = program === 'node' ? host.execPath : program
      const cwd = options.entry.cwd === 'root' ? options.root : options.checkout
      const handle = yield* spawner.spawn(ChildProcess.make(executable, args, { cwd, stdin: 'ignore', env: options.env ?? {}, extendEnv: true }))
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })

      return { code: yield* ChildEnd.code(handle), output: `${stdout}${stderr}`.trim() }
    }),
  ).pipe(Effect.withSpan('regen command', { attributes: { generator: options.entry.name } }))

const selects = (value: string, entry: Generated) => {
  const trimmed = value.replace(/\/+$/u, '')
  return entry.name === trimmed || entry.paths.some(file => file === trimmed || file.startsWith(`${trimmed}/`))
}

/** The changed files of one generator, and the ones that still hold conflict markers after it ran. */
const changedOf = (before: ReadonlyArray<PathText>, after: ReadonlyArray<PathText>) =>
  after.filter(entry => before.find(previous => previous.file === entry.file)?.text !== entry.text)

const regenerate = Effect.fn('regen regenerate')(function* (options: {
  readonly root: string
  readonly checkout: string
  readonly entries: ReadonlyArray<Generated>
}) {
  const failures: Array<{ readonly name: string; readonly detail: string; readonly code: number }> = []
  yield* Effect.forEach(
    options.entries,
    entry =>
      Effect.gen(function* () {
        const before = yield* readPaths({ root: options.root, paths: entry.paths })
        const result = yield* runCommand({ root: options.root, checkout: options.checkout, entry, argv: entry.regenerate(options.root) })
        const after = yield* readPaths({ root: options.root, paths: entry.paths })
        const conflicted = after.filter(state => state.conflicted)
        const changed = changedOf(before, after)
        const wasConflicted = before.some(state => state.conflicted)
        if (result.code !== 0) failures.push({ name: entry.name, code: result.code, detail: `exited ${result.code}:\n${result.output}` })
        if (conflicted.length > 0)
          failures.push({
            name: entry.name,
            code: 1,
            detail: `still holds conflict markers in ${conflicted.map(state => state.file).join(', ')}`,
          })
        yield* Console.log(
          `${entry.name}: ${changed.length === 0 ? 'unchanged' : `${wasConflicted ? 'regenerated' : 'updated'} ${changed.map(state => state.file).join(', ')}`}`,
        )
      }),
    { concurrency: 1, discard: true },
  )
  if (failures.length === 0) return
  for (const failure of failures) yield* Console.error(`${failure.name}: ${failure.detail}`)
  return yield* new RegenFailed({
    message: `${failures.length} generator(s) could not produce their files: ${failures.map(failure => failure.name).join(', ')}`,
    hint: 'Fix what its own error names, then run node --run regen again. A file that still holds conflict markers is regenerated, never merged by hand.',
    code: ChildEnd.combine(failures.map(failure => failure.code)),
  })
})

const check = Effect.fn('regen check')(function* (options: {
  readonly root: string
  readonly checkout: string
  readonly entries: ReadonlyArray<Generated>
  readonly noCache: boolean
}) {
  const failed: Array<{ readonly name: string; readonly code: number; readonly verdict: CheckVerdict }> = []
  // A check writes nothing, so every generator is keyed on one reading of the tree.
  const reads = GateCache.reads()
  yield* Effect.forEach(
    options.entries,
    entry =>
      Effect.gen(function* () {
        const scope = {
          gate: `regen ${entry.name}`,
          root: options.root,
          globs: cacheInputsOf(entry),
          noCache: options.noCache || options.root !== options.checkout,
          reads,
        }
        const conflictedPaths = Effect.map(readPaths({ root: options.root, paths: entry.paths }), states =>
          states.filter(state => state.conflicted).map(state => state.file),
        )
        const answered = Effect.fn('regen answer')(function* (result: { readonly code: number; readonly output: string }, current: string) {
          const verdict = verdictOf({ ...result, conflicted: yield* conflictedPaths, paths: entry.paths })
          if (verdict === undefined) yield* Console.log(`${entry.name}: ${current}`)
          else failed.push({ name: entry.name, code: result.code, verdict })

          return verdict === undefined
        })
        const verify = entry.verify
        const verified =
          verify === undefined
            ? yield* GateCache.runCached({
                scope,
                run: answered({ code: 0, output: '' }, "no check; CI's pnpm install --frozen-lockfile proves the lockfile is current"),
              })
            : yield* GateCache.runRecorded({
                scope,
                always: [...entry.paths, ...always],
                run: env =>
                  Effect.flatMap(runCommand({ root: options.root, checkout: options.checkout, entry, argv: verify(options.root), env }), result =>
                    answered(result, 'current'),
                  ),
              })
        if (verified.cached) yield* Console.log(`${entry.name}: skipped, its inputs and generated files are unchanged`)
      }),
    { concurrency: 1, discard: true },
  )
  if (failed.length === 0) return yield* Console.log('regen: every generated file is current')
  for (const failure of failed) yield* Console.error(`${failure.name}:\n${failure.verdict.output}`)
  const stale = failed.filter(failure => failure.verdict.kind === 'stale')
  const broken = failed.filter(failure => failure.verdict.kind === 'failed')
  const crash = ChildEnd.crashOf(failed.map(failure => failure.code))
  if (stale.length === 0)
    return yield* new RegenFailed({
      message: `could not check: ${broken.map(failure => failure.name).join(', ')}`,
      hint: 'No check called a generated file stale, so running the generators again may not help: fix what its own output names. On a copy of the tree with no node_modules, install first.',
      code: crash ?? 1,
    })
  return yield* new RegenFailed({
    message: `stale: ${stale.flatMap(failure => failure.verdict.paths).join(', ')}${broken.length === 0 ? '' : `; could not check: ${broken.map(failure => failure.name).join(', ')}`}`,
    hint: 'Run node --run regen in this tree, then commit the regenerated files. A write in a copy — a scratch clone, a remote-test.sh copy — is thrown away with the copy, so the same stale check repeats there forever.',
    code: crash ?? 1,
  })
})

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const args = (yield* (yield* Stdio.Stdio).args).filter(arg => arg !== '--')
  const options = yield* parse(args)
  const checkout = path.resolve(import.meta.dirname, '..', '..')
  const root = options.root === undefined ? checkout : path.resolve(options.root)
  const unknown = options.only.filter(value => !generated.some(entry => selects(value, entry)))
  if (unknown.length > 0)
    return yield* new RegenFailed({
      message: `--only names no generated file or generator: ${unknown.join(', ')}`,
      hint: `Use one of: ${generated.map(entry => entry.name).join(', ')}; or a path such as ${generated[1]?.paths[0] ?? 'docs/reference/operations.md'}.`,
    })
  const entries = options.only.length === 0 ? generated : generated.filter(entry => options.only.some(value => selects(value, entry)))
  yield* requireInstalled(checkout)
  return yield* options.check ? check({ root, checkout, entries, noCache: options.noCache }) : regenerate({ root, checkout, entries })
}).pipe(Effect.catchTag(['RegenFailed', 'StaleInstall'], error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.andThen(Effect.fail(error)))))

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
