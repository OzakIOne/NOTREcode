import * as NodeServices from '@effect/platform-node/NodeServices'
import { afterAll, beforeAll } from '@effect/vitest'
import { Duration, Effect, FileSystem, Option, Path, Record, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { expect } from 'vitest'
import { select } from '../src/test-select.ts'
import { VitestRecord } from '../src/vitest-record.ts'

/**
 * One scratch jj repository and the runtime map a unit run writes into it, shared by the five `test-select` concern
 * files (`test-select.test.ts`, `-traces`, `-record`, `-checks`, `-recording`): every case opens a new jj change, so its diff
 * is only its own edit. A case writes the record it needs (`recorded`), through the Schema of Vitest's own file; a real
 * Vitest run costs over a second, so only the cases about a run start one, and `test-select-recording.test.ts` holds the
 * written record to what a real run leaves. Split from one 905-line file
 * (2026-12-08) so a change selects the concern it touches instead of all 27 cases: measured case shares 50.9 % selection,
 * 24.5 % read traces, 17.1 % record integrity, 7.5 % `checks.select`.
 */
const repo = new URL('../../../', import.meta.url).pathname

interface CommandResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

/**
 * One child process, bounded by a timeout; a timeout kills it and reports `timedOut`, never a code of 0. The same shape
 * `test-select.ts` runs its own commands with, written here because a plugin's test may not import `tooling/gates`.
 */
const run = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Record<string, string | undefined> | undefined
  readonly timeout: Duration.Input
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, extendEnv: true }))
      const finished = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      ).pipe(Effect.timeoutOption(input.timeout))
      return yield* Option.match(finished, {
        onNone: (): Effect.Effect<CommandResult> => Effect.succeed({ code: -1, stdout: '', stderr: '', timedOut: true }),
        onSome: ([code, stdout, stderr]) => Effect.succeed({ code: Number(code), stdout, stderr, timedOut: false }),
      })
    }),
  )

/**
 * The fixture's manifest, the toolchain edit a later case makes to it (`imports` moves what a specifier resolves to), and
 * the edit after it that only touches `scripts`, which no module can see.
 */
const manifest = `${JSON.stringify({ name: 'test-select-fixture', private: true, type: 'module' }, undefined, 2)}\n`

export const editedManifest = manifest.replace('"type": "module"', '"type": "module", "imports": { "#a": "./a.ts" }')

export const scriptsManifest = editedManifest.replace('"type": "module"', '"type": "module", "scripts": { "fixture": "vitest" }')

/**
 * A unit test that finds a path of the checkout relative to itself, the way a test that reads an image, a note or the
 * manifest has to; `also` is a word its source carries too (the manifest field it reads).
 */
export const namingTestFile = (path: string, also = '') =>
  `import { expect, it } from 'vitest'\n\nit('names ${path} ${also}', () => {\n  expect(new URL('./${path}', import.meta.url).pathname.length).toBeGreaterThan(0)\n})\n`

/**
 * One `unit` project whose records land inside the fixture, never in this checkout's own cache. Its config imports
 * `fixture-include.ts` and its global setup imports `setup-helper.ts`, so the record names both as the project's own
 * inputs: editing either decides which files run, exactly as editing the config file itself does.
 */
const config = `import { defineConfig } from 'vitest/config'\nimport { include } from './fixture-include.ts'\n\nexport default defineConfig({\n  cacheDir: 'node_modules/.vitest',\n  test: { experimental: { recordDependencies: true }, projects: [{ test: { name: 'unit', include, globalSetup: ['global-setup.ts'] } }] },\n})\n`

/** The config's own import: the include list, and the edit that changes which files the project collects. */
const includeFile = `export const include = ['*.test.ts', 'pkg/*.test.ts']\n`

/** The global setup and the module it imports: the second input a record names for the project. */
const globalSetupFile = `import { label } from './setup-helper.ts'\n\nexport default (): void => {\n void label\n}\n`

const setupHelperFile = `export const label = 'fixture'\n`

/** Two modules with one test file each, so a selection is one file or neither. The value the module returns changes
 * between cases while the test stays green: only what a file loaded decides the selection, never what it returns. */
export const moduleFile = (name: string, value: number) => `export const ${name} = (): number => ${value}\n`

/** A one-importer lockfile v9 resolving one package at `version`. */
export const lockfile = (version: string) =>
  [
    "lockfileVersion: '9.0'",
    '',
    'importers:',
    '',
    '  .:',
    '    dependencies:',
    '      left-pad:',
    `        specifier: ${version}`,
    `        version: ${version}`,
    '',
    'packages:',
    '',
    `  left-pad@${version}:`,
    `    resolution: {integrity: sha512-${version}}`,
    '',
    'snapshots:',
    '',
    `  left-pad@${version}: {}`,
    '',
  ].join('\n')

export const testFile = (name: string) =>
  `import { expect, it } from 'vitest'\nimport { ${name} } from './${name}.ts'\n\nit('${name}', () => {\n  expect(${name}()).toBeGreaterThan(0)\n})\n`

/**
 * A unit test that reads a data file at run time, through the Effect filesystem, and imports it from nowhere: the record
 * lists what a test file imported, and a read is not an import, so no record can name this file as its input.
 */
const dataTestFile = `import * as NodeServices from '@effect/platform-node/NodeServices'\nimport { Effect, FileSystem } from 'effect'\nimport { expect, it } from 'vitest'\n\nit('reads the fixture data', async () => {\n  const contents = await Effect.runPromise(\n    Effect.gen(function* () {\n      const fs = yield* FileSystem.FileSystem\n      return yield* fs.readFileString(new URL('./data.txt', import.meta.url).pathname)\n    }).pipe(Effect.provide(NodeServices.layer)),\n  )\n  expect(contents.length).toBeGreaterThan(0)\n})\n`

/**
 * Where Vitest keeps the fixture's record: the folder is the hash of the root project's name, which the fixture leaves
 * empty. A real run after a written record reads and extends that file, as it does its own.
 */
export const recordPath = 'node_modules/.vitest/vitest/da39a3ee5e6b4b0d3255bfef95601890afd80709/dependencies.json'

/** Per test file, the modules it loads beside itself. */
type Loads = Readonly<Record<string, ReadonlyArray<string>>>

const VitestRecordText = Schema.fromJsonString(VitestRecord)
const configModules = ['vitest.config.ts', 'fixture-include.ts']
const setupModules = ['global-setup.ts', 'setup-helper.ts']
const baseLoads = { 'a.test.ts': ['a.ts'], 'b.test.ts': ['b.ts'], 'data.test.ts': [] } satisfies Loads

/** The record a run of `loads` leaves over `previous`: a file that did not run keeps the row it had. */
const recordOver = (previous: VitestRecord | undefined, loads: Loads): VitestRecord => {
  const at = 1_760_000_000_000
  const known = previous?.projects['unit']
  const modules = [...(known?.modules ?? [])]
  const row = (files: ReadonlyArray<string>) => ({
    at,
    deps: files.map(file => {
      const index = modules.indexOf(file)
      return index === -1 ? modules.push(file) - 1 : index
    }),
  })
  const config = row(configModules)
  const globalSetup = row(setupModules)
  const files = { ...known?.files, ...Record.map(loads, (loaded, file) => row([file, ...loaded])) }
  return {
    version: 2,
    projects: {
      '': { modules: ['vitest.config.ts', 'fixture-include.ts'], config: { at, deps: [0, 1] }, files: {} },
      unit: { modules, config, globalSetup, files },
    },
  }
}

const build = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectory({ prefix: 'test-select-' })
  const write = (relative: string, contents: string) =>
    Effect.gen(function* () {
      const target = path.join(root, relative)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.writeFileString(target, contents)
    })
  // jj reads `JJ_CONFIG` in place of the user's own files: a scratch repository needs no identity from this machine.
  yield* write('jj-config.toml', 'user.name = "Test Select"\nuser.email = "test-select@example.invalid"\n')
  const env = { JJ_CONFIG: path.join(root, 'jj-config.toml') }
  const jj = (args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const result = yield* run({ command: 'jj', args, cwd: root, env, timeout: '30 seconds' })
      expect(result.code, `jj ${args.join(' ')}: ${result.stdout}${result.stderr}`).toBe(0)
    })
  yield* write('.gitignore', 'node_modules/\njj-config.toml\n')
  yield* write('package.json', manifest)
  yield* write('vitest.config.ts', config)
  yield* write('fixture-include.ts', includeFile)
  yield* write('global-setup.ts', globalSetupFile)
  yield* write('setup-helper.ts', setupHelperFile)
  yield* write('a.ts', moduleFile('a', 1))
  yield* write('b.ts', moduleFile('b', 2))
  yield* write('g.ts', moduleFile('g', 5))
  yield* write('a.test.ts', testFile('a'))
  yield* write('b.test.ts', testFile('b'))
  // A data file one test file reads at run time, and the test that reads it: both are tracked, and no record names the
  // data file, because a read leaves no module edge behind.
  yield* write('data.txt', 'one\n')
  yield* write('data.test.ts', dataTestFile)
  // The fixture resolves `vitest` through its own `node_modules`, so the records it writes stay inside the fixture.
  yield* fs.makeDirectory(path.join(root, 'node_modules'), { recursive: true })
  yield* fs.symlink(path.join(repo, 'node_modules/vitest'), path.join(root, 'node_modules/vitest'))
  // The data test reads through the Effect filesystem, so the fixture resolves what it imports from this checkout too.
  yield* fs.symlink(path.join(repo, 'node_modules/effect'), path.join(root, 'node_modules/effect'))
  yield* fs.symlink(path.join(repo, 'node_modules/@effect'), path.join(root, 'node_modules/@effect'))
  yield* jj(['git', 'init'])
  yield* jj(['describe', '-m', 'base'])
  // The base change holds the whole fixture; every case opens a new change on top of it, so `@-` is the base.
  yield* jj(['new'])

  const next = jj(['new'])
  // The `unit` project, all of it or only the files named: any run refreshes the record, and one file's run is what a
  // reader does between two selections of the same change.
  const runUnit = (files: ReadonlyArray<string> = [], code = 0) =>
    Effect.gen(function* () {
      const result = yield* run({
        command: 'node',
        args: [path.join(repo, 'node_modules/vitest/vitest.mjs'), 'run', '--project', 'unit', ...files],
        cwd: root,
        env: { ...env, CI: '1', NO_COLOR: '1' },
        timeout: '120 seconds',
      })
      expect(result.code, `the recording run: ${result.stdout}${result.stderr}`).toBe(code)
    })
  // The record a run of the base test files and of `loads` would leave, without the run.
  const recorded = (loads: Loads = {}) =>
    Effect.gen(function* () {
      const text = yield* Effect.option(fs.readFileString(path.join(root, recordPath)))
      const previous = Option.isSome(text) ? yield* Schema.decodeEffect(VitestRecordText)(text.value) : undefined
      yield* write(recordPath, yield* Schema.encodeEffect(VitestRecordText)(recordOver(previous, { ...baseLoads, ...loads })))
    })
  return { root, write, next, run: runUnit, recorded }
})

/** The scratch repository one concern file shares: `write` one fixture file, `next` a jj change, `recorded` the runtime map. */
type Fixture = Effect.Success<typeof build>

interface FixtureHandle {
  readonly root: string
  readonly write: Fixture['write']
  readonly next: Fixture['next']
  readonly run: Fixture['run']
  readonly recorded: Fixture['recorded']
}

/**
 * Build the scratch repository for one concern file: the hooks are registered on the calling file, and every accessor
 * waits for `beforeAll` so a file's cases read unchanged from the file this fixture came from.
 */
export const useTestSelectFixture = () => {
  let built: Fixture | undefined
  const need = () => {
    if (built === undefined) throw new Error('the test-select fixture is built in beforeAll')
    return built
  }
  beforeAll(
    () =>
      Effect.runPromise(build.pipe(Effect.provide(NodeServices.layer))).then(value => {
        built = value
      }),
    60_000,
  )
  afterAll(() =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        if (built === undefined) return
        yield* Effect.ignore(fs.remove(built.root, { recursive: true, force: true }))
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  )
  const fixture: FixtureHandle = {
    get root() {
      return need().root
    },
    get write() {
      return need().write
    },
    get next() {
      return need().next
    },
    get run() {
      return need().run
    },
    get recorded() {
      return need().recorded
    },
  }
  /** The tool's own answer, in this file's scratch repository: the selection with each file's reasons (`why`). */
  const explained = (base = '@-') => select({ base, directory: fixture.root }).pipe(Effect.map(answer => answer.selection))
  /** The selection without `why`: the cases that pin which files run, not the rule that named each. */
  const selection = (base = '@-') =>
    Effect.map(explained(base), answer => {
      const { why: _why, ...rest } = answer
      return rest
    })
  return { fixture, selection, explained }
}
