/**
 * What the type-level message parser of `defineTexts` costs `tsc`, on 5 000 synthetic messages against the same 5 000
 * messages declared as plain strings (`plans/work/i18n.md`, risks 7: "template literal types over thousands of messages
 * could slow `tsc` and the editor; T0 measures it before any migration").
 *
 *   node verification/bench/texts-types/measure.ts [--runs 3] [--messages 5000] [--keep]
 *
 * Five programs, each its own `tsc -p` on its own `tsconfig.json` (the flags of `tsconfig.base.json` that read types):
 *
 * - `empty`: one exported constant. What starting `tsc` costs here at all.
 * - `none`: the 5 000 messages as a plain `as const` object, importing nothing. The messages without the catalogue.
 * - `import`: `defineTexts` imported and called with no key. The declaration module and its graph, without the parser.
 * - `parsed`: 50 declarations of 100 keys through `defineTexts`. The compiler infers the mapped type; each key's own
 *   message is read when something asks for that key's call.
 * - `consumed`: the same declarations, plus one type line per key that reads its call's parameters — what a call site
 *   pays, and the only variant where the compiler reads all 5 000 messages.
 *
 * The fixtures are generated under `packages/runtime-contracts/node_modules/.cache/texts-types/`, so the imports resolve
 * exactly as the package's own files do (`effect`, `@notrecode/kernel`) without a path mapping; nothing is tracked, and
 * `--keep` leaves the generated `.ts` there to read. A bench, not a test: it asserts nothing about time.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@notrecode/host'
import { Clock, Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

class BenchFailed extends Schema.TaggedError<BenchFailed>()('TextsTypeBenchFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The message shapes an author writes, one per key so the corpus holds every form the subset reads. */
const shapes: ReadonlyArray<(index: number) => string> = [
  index => `Worker ${index} released the hold.`,
  index => `Task ${index} names {name}.`,
  index => `Task ${index} counts {count, number} files.`,
  index => `Task ${index}: {count, plural, =0 {no thread keeps} one {# thread keeps} other {# threads keep}} this machine awake.`,
  index => `Task ${index}: {n, plural, one {# file of {who}} other {# files of {who}}} stayed.`,
  index => `Task ${index}: {mode, select, all {Every thread} most {Most threads} other {Some threads}} counted.`,
  index => `Task ${index} opens <link>settings</link> for {who}.`,
]

/** One message of the corpus: the shape and the index, so no two keys carry the same English. */
const messageOf = (index: number): string => (shapes[index % shapes.length] ?? shapes[0] ?? (() => ''))(index)

interface Corpus {
  readonly plugins: number
  readonly keysPerPlugin: number
  readonly messages: number
}

const corpusOf = (messages: number): Corpus => ({ plugins: Math.round(messages / 100), keysPerPlugin: 100, messages })

/** One declaration's keys, as the object literal an author writes. */
const declarationOf = (corpus: Corpus, plugin: number): ReadonlyArray<readonly [string, string]> =>
  Array.from({ length: corpus.keysPerPlugin }, (_, key) => [`key${key}`, messageOf(plugin * corpus.keysPerPlugin + key)] as const)

const literal = (value: string): string => JSON.stringify(value)

/** The variant that declares the messages with no catalogue at all, which is what "against none" means here. */
const noneProgram = (corpus: Corpus): string => {
  const entries = Array.from({ length: corpus.plugins }, (_, plugin) =>
    declarationOf(corpus, plugin).map(([key, message]) => [`bench${plugin}.${key}`, message] as const),
  ).flat()
  return `export const texts = {\n${entries.map(([key, message]) => `  ${literal(key)}: ${literal(message)},`).join('\n')}\n} as const\n`
}

/** The variant that loads the declaration module and its graph, and reads no message. */
const importProgram = (define: string): string => `import { defineTexts } from ${literal(define)}\n\nexport const bench = defineTexts('bench', {})\n`

/**
 * The variant under measurement: every message read by the type-level parser at compile time. `consumed` adds one line
 * per key that reads that key's call parameters, which is what a call site pays: the declaration's own mapped type is
 * resolved lazily, so a program that only declares the keys never makes the compiler read every message.
 */
const parsedProgram = (corpus: Corpus, define: string, consumed: boolean): string => {
  const declarations = Array.from({ length: corpus.plugins }, (_, plugin) => {
    const keys = declarationOf(corpus, plugin)
      .map(([key, message]) => `  ${key}: ${literal(message)},`)
      .join('\n')
    const declaration = `export const bench${plugin} = defineTexts(${literal(`bench-${plugin}`)}, {\n${keys}\n})\n`
    if (!consumed) return declaration
    const calls = declarationOf(corpus, plugin)
      .map(([key]) => `export type Arguments${plugin}_${key} = CallArguments<typeof bench${plugin}.${key}>`)
      .join('\n')
    return `${declaration}${calls}\n`
  })
  const prelude = 'type CallArguments<Call> = Call extends (...arguments_: infer Arguments) => unknown ? Arguments : never\n'
  return `import { defineTexts } from ${literal(define)}\n\n${prelude}\n${declarations.join('\n')}`
}

const emptyProgram = (): string => 'export const bench = 0\n'

/**
 * The `tscOptions` of `tsconfig.base.json` that read types, written into each variant's own `tsconfig.json` — the way the
 * repository's own typecheck starts `tsc`, rather than a flag list TypeScript 7 refuses beside a config. `typeRoots`
 * names an empty directory, so no `@types` is loaded: `@types/node` costs the same in every variant and would only hide
 * the difference this bench is about.
 */
const tsconfigOf = (typeRoots: string): string =>
  `${JSON.stringify(
    {
      compilerOptions: {
        target: 'ESNext',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        allowImportingTsExtensions: true,
        verbatimModuleSyntax: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        typeRoots: [typeRoots],
      },
      include: ['keys.ts'],
      exclude: [],
    },
    null,
    2,
  )}\n`

interface Captured {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** One process, captured whole: `tsc` is the tool this bench measures, so it is started the way the repository starts it. */
const capture = (input: { readonly command: string; readonly args: ReadonlyArray<string>; readonly cwd: string }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(input.command, [...input.args], { cwd: input.cwd }))
      const [code, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )

      return { code: Number(code), stdout, stderr } satisfies Captured
    }),
  )

interface Sample {
  readonly variant: string
  readonly run: number
  readonly millis: number
}

interface Measured {
  readonly variant: string
  readonly min: number
  readonly runs: ReadonlyArray<number>
}

interface Result {
  readonly messages: number
  readonly corpus: Corpus
  readonly samples: ReadonlyArray<Sample>
  readonly summary: ReadonlyArray<Measured>
  readonly root: string
}

interface MeasureOptions {
  readonly runs: number
  readonly messages: number
  readonly keep: boolean
}

const summaryOf = (samples: ReadonlyArray<Sample>): ReadonlyArray<Measured> => {
  const variants = [...new Set(samples.map(sample => sample.variant))]
  return variants.map(variant => {
    const runs = samples.filter(sample => sample.variant === variant).map(sample => sample.millis)
    return { variant, min: Math.min(...runs), runs }
  })
}

const line = (measured: Measured, width: number): string =>
  `${measured.variant.padEnd(width)} min ${String(measured.min).padStart(6)} ms   runs ${measured.runs.join(', ')}`

/**
 * The measurement: generate the five programs, run `tsc` over each `runs` times, and answer every sample. A fleet host
 * starts this file through a named test file, which is the only way to start a program there.
 */
const measure = (options: MeasureOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const root = yield* path.fromFileUrl(new URL('../../..', import.meta.url))
    const packageRoot = path.join(root, 'packages', 'runtime-contracts')
    const scratch = path.join(packageRoot, 'node_modules', '.cache', 'texts-types')
    const types = path.join(scratch, 'empty-types')
    const tsc = path.join(root, 'node_modules', '.bin', host.platform === 'win32' ? 'tsc.cmd' : 'tsc')
    if (!(yield* fs.exists(tsc))) {
      return yield* new BenchFailed({
        message: `\`tsc\` is not installed at ${tsc}.`,
        hint: 'Install the workspace dependencies (pnpm install) before running a bench.',
      })
    }
    yield* fs.makeDirectory(types, { recursive: true })

    const corpus = corpusOf(options.messages)
    const define = path.relative(path.join(scratch, 'parsed'), path.join(packageRoot, 'src', 'texts', 'define.ts'))
    const programs: ReadonlyArray<readonly [string, string]> = [
      ['empty', emptyProgram()],
      ['none', noneProgram(corpus)],
      ['import', importProgram(define)],
      ['parsed', parsedProgram(corpus, define, false)],
      ['consumed', parsedProgram(corpus, define, true)],
    ]

    const samples: Array<Sample> = []
    for (const [variant, source] of programs) {
      const directory = path.join(scratch, variant)
      yield* fs.makeDirectory(directory, { recursive: true })
      yield* fs.writeFileString(path.join(directory, 'keys.ts'), source)
      const config = path.join(directory, 'tsconfig.json')
      yield* fs.writeFileString(config, tsconfigOf(types))
      const args = ['-p', config]
      for (let run = 1; run <= options.runs; run += 1) {
        const started = yield* Clock.currentTimeMillis
        const result = yield* capture({ command: tsc, args, cwd: root })
        const millis = (yield* Clock.currentTimeMillis) - started
        if (result.code !== 0) {
          return yield* new BenchFailed({
            message: `\`tsc\` refused the ${variant} program (exit ${result.code}):\n${result.stdout}${result.stderr}`,
            hint: 'The generated fixture is wrong rather than slow: read the diagnostics above, then the program the variant wrote.',
          })
        }
        samples.push({ variant, run, millis })
        yield* Console.log(JSON.stringify({ kind: 'sample', variant, run, millis }))
      }
    }

    if (!options.keep) yield* fs.remove(scratch, { recursive: true, force: true })
    const summary = summaryOf(samples)
    const width = Math.max(...summary.map(measured => measured.variant.length))
    yield* Console.log(
      `texts-types: ${corpus.messages} messages, ${corpus.plugins} declarations of ${corpus.keysPerPlugin} keys, ${options.runs} run(s) each, on ${host.platform}/${host.arch}`,
    )
    for (const measured of summary) yield* Console.log(line(measured, width))
    const of = (variant: string): number => summary.find(measured => measured.variant === variant)?.min ?? 0
    const per = (variant: string): number => (of(variant) - of('none')) / corpus.messages
    yield* Console.log(
      `consumed-none +${of('consumed') - of('none')} ms over ${corpus.messages} messages (${per('consumed').toFixed(2)} ms each); parsed-none +${of('parsed') - of('none')} ms; consumed-parsed +${of('consumed') - of('parsed')} ms; import-none +${of('import') - of('none')} ms; none-empty +${of('none') - of('empty')} ms`,
    )

    return { messages: corpus.messages, corpus, samples, summary, root } satisfies Result
  })

/** `--runs <n>`, `--messages <n>` and `--keep`: a bench is run by hand, so its two knobs are read by hand too. */
const optionsOf = (args: ReadonlyArray<string>): MeasureOptions => {
  const value = (flag: string, fallback: number): number => {
    const found = args.findIndex(arg => arg === flag)
    const parsed = Number(found === -1 ? undefined : args[found + 1])
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback
  }
  return { runs: value('--runs', 3), messages: value('--messages', 5_000), keep: args.includes('--keep') }
}

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  yield* measure(optionsOf(args))
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), Effect.runPromise)
