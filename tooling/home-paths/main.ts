import { Effect, FileSystem } from 'effect'

/**
 * A home directory is a machine's, never a project's: product code that spells `~/dev/x`, `$HOME/.tool` or
 * `/Users/<someone>/…` assumes one person's layout and breaks on every other machine. The one place allowed to read
 * `MAOCODE_HOME`/`HOME` is `packages/host/src/home.ts`; everything else takes the resolved directory as an option or a
 * service. This scans the product sources for the literal forms and reports each hit, with a line number.
 *
 * Not a type checker: it reads text, so it runs in `tree-guards.ts` (a change it would catch selects none of it).
 */

export interface SourceFile {
  readonly path: string
  readonly text: string
}

export interface Violation {
  readonly path: string
  readonly line: number
  readonly text: string
}

/**
 * The forms that mean "a path on this machine": a home-directory call, a real person's home in an absolute path, and
 * `$HOME`/`~` used *in code* (string literals are stripped first, so a help text that shows `~/dev/app` is not a
 * read). The declared home (`$HOME/.maocode`) is the product's own, not an assumed layout, and is left out.
 */
const patterns: ReadonlyArray<RegExp> = [
  /(^|[^A-Za-z0-9_.-])homedir\s*\(/u,
  /\/Users\/(?!me\/|pat\/|someone\/|example\/|<)[A-Za-z0-9._-]+\//u,
  /\/home\/(?!me\/|pat\/|someone\/|example\/|<)[A-Za-z0-9._-]+\//u,
  /\benv(\.|\[['"]?)HOME/u,
]

/** The patterns only a path built in code can match: a literal in a hint is not a read. */
const codePatterns: ReadonlyArray<RegExp> = [/(^|[^A-Za-z0-9_.-])~\//u, /\$\{?HOME\}?\//u]

/** A line with its string literals blanked out, so `'~/dev/app'` in a hint cannot count as code. */
const codeOf = (line: string): string =>
  line
    .replace(/'[^'\\]*(\\.[^'\\]*)*'/gu, "''")
    .replace(/"[^"\\]*(\\.[^"\\]*)*"/gu, '""')
    .replace(/`[^`\\]*(\\.[^`\\]*)*`/gu, '``')

const declaredHome = (line: string) => line.replaceAll('$HOME/.maocode', '').replaceAll('~/.maocode', '')

/** Files whose home paths are the feature, not a guess (each with its reason); an entry here is a reviewed decision. */
export const allowed: Readonly<Record<string, string>> = {
  'packages/host/src/home.ts': 'the one place that reads MAOCODE_HOME and HOME; every other surface calls it',
  'apps/cli/src/main.ts': 'the compile cache is set before the first chunk loads, so this one line cannot import @maocode/host; it follows the same rule',
}

/** The files a scan reads: a package's `src` folder, never node_modules, tests, scenes or generated output. */
export const isProductSource = (file: string): boolean => /^(plugins|packages|apps)\/[^/]+\/src\/(?!ui\/scenes\.ts)[^/]+\.(ts|tsx)$/u.test(file)

const isComment = (line: string) => /^\s*(\*|\/\/|\/\*)/u.test(line)

/** Every line of `files` that spells a home path, in file order. */
export const homePathViolations = (files: ReadonlyArray<SourceFile>): ReadonlyArray<Violation> =>
  files
    .filter(file => isProductSource(file.path) && !(file.path in allowed))
    .flatMap(file =>
      file.text.split('\n').flatMap((line, index) => {
        if (isComment(line)) return []
        const stripped = declaredHome(line)
        const hit = patterns.some(pattern => pattern.test(stripped)) || codePatterns.some(pattern => pattern.test(codeOf(stripped)))
        return hit ? [{ path: file.path, line: index + 1, text: line.trim() }] : []
      }),
    )

/** Reads the product sources under `root` and scans them: a package's `src` folder only, no node_modules, scenes or generated files. */
export const scanHomePaths = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const patterns = ['plugins/*/src/**/*.ts', 'packages/*/src/**/*.ts', 'apps/*/src/**/*.ts']
    const excluded = ['**/node_modules/**', '**/*.gen.ts', '**/ui/scenes.ts', '**/generated/**', '**/artifacts/**']
    const listed = yield* Effect.forEach(
      patterns,
      pattern => fs.glob(pattern, { root, exclude: excluded }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])),
      { concurrency: 3 },
    )
    const sources = yield* Effect.forEach(
      [...new Set(listed.flat())].toSorted(),
      relative =>
        Effect.gen(function* () {
          const text = yield* fs.readFileString(relative).pipe(Effect.orElseSucceed(() => ''))
          return { path: relative, text } satisfies SourceFile
        }),
      { concurrency: 16 },
    )
    return homePathViolations(sources)
  })
