import { Host } from '@notrecode/host'
import { Duration, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CreateInput, type CreateResult, PluginOperationFailed } from './contracts.ts'
import { providerTemplateFiles, providerTemplateOperation, providerTemplatePackages } from './templates/provider/index.ts'

/**
 * `plugins.create`: a plugin scaffold an agent (or a person) can test and activate in one call. The default template is
 * the smallest complete notrecode plugin: a manifest, a contract (`defineOperation`), an implementation kept apart from the
 * wiring so it can be tested alone, the plugin, a test that calls the operation through a real kernel, and a README.
 * `template: 'provider'` writes the same shape for a CLI this installation does not know yet: a protocol adapter, the
 * `agent-runtimes` plugin that drives it, and the conformance test every adapter passes.
 */

const camel = (text: string) => text.replaceAll(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase())
const title = (id: string) =>
  id
    .split('-')
    .map(word => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
    .join(' ')

/** The files of a new plugin, relative to its directory. */
const templateFiles = (options: { readonly id: string; readonly operation: string; readonly description: string }) => {
  const name = camel(options.operation.split('.').slice(1).join('-')) || 'hello'
  const constant = `${camel(options.id)}${name.slice(0, 1).toUpperCase()}${name.slice(1)}`
  return {
    'notrecode.plugin.json': `${JSON.stringify(
      {
        id: options.id,
        name: title(options.id),
        description: options.description,
        version: '0.1.0',
        entry: 'src/plugin.ts',
        capabilities: { operations: [options.operation], permissions: [] },
      },
      null,
      2,
    )}\n`,
    'package.json': `${JSON.stringify({ name: `notrecode-plugin-${options.id}`, version: '0.1.0', private: true, type: 'module', description: options.description }, null, 2)}\n`,
    'src/contract.ts': `import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'

export const ${constant} = defineOperation({
  id: '${options.operation}',
  kind: 'query',
  description: 'Greets someone by name. Replace it with what ${options.id} does.',
  input: Schema.Struct({ name: Schema.NonEmptyString }),
  output: Schema.Struct({ greeting: Schema.String }),
})
`,
    'src/impl.ts': `import { Effect } from 'effect'
import type { ${constant} } from './contract.ts'

/** The behavior, kept apart from the wiring so it can change without touching the plugin. */
export const ${name} = (input: typeof ${constant}.input.Type) => Effect.succeed({ greeting: \`Hello, \${input.name}!\` })
`,
    'src/plugin.ts': `import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { ${constant} } from './contract.ts'
import { ${name} } from './impl.ts'

export default definePlugin({
  id: '${options.id}',
  version: '0.1.0',
  operations: [${constant}],
  setup: Effect.succeed([contribute(${constant}).impl({ name: '${options.id}', run: ${name} })]),
})
`,
    [`test/${options.id}.test.ts`]: `import { assert, describe, it } from '@effect/vitest'
import { layer } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { ${constant} } from '../src/contract.ts'
import plugin from '../src/plugin.ts'

describe('${options.id}', () => {
  it.effect('${options.operation} answers through the kernel', () =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      assert.deepStrictEqual(yield* kernel.invoke(${constant}, { name: 'Ada' }), { greeting: 'Hello, Ada!' })
    }).pipe(Effect.provide(layer([plugin]))),
  )
})
`,
    'README.md': `# ${title(options.id)}

${options.description}

Scaffolded by \`plugins.create\`. Operations: \`${options.operation}\` (\`src/contract.ts\`, implemented in \`src/impl.ts\`, wired in \`src/plugin.ts\`).

1. Test: \`vitest run --root .\` (the scaffold linked \`node_modules\` to the NOTREcode it was created with).
2. Activate: \`notre plugins install <this directory>\` (isolated with what the manifest declares; add \`--grant trusted\` to run it in-process); after an edit, \`notre plugins update ${options.id}\`.
3. Try it: \`notre ops run ${options.operation} '{"name":"Ada"}'\`.
`,
  }
}

/** Packages the scaffold imports, linked from the NOTREcode that created it so its test and plugin resolve them anywhere. */
const linkedPackages = ['effect', '@notrecode/kernel', 'vitest', '@effect/vitest']

/**
 * The provider scaffold also imports the runtime that drives its adapter and the contract suite it is checked against.
 * Neither is a dependency of this plugin, so they are looked for beside `@notrecode/kernel` (the workspace layout holds
 * `packages/agent-runtime-contracts` and `plugins/agent-runtimes` there); when they cannot be found the scaffold is still
 * written, and its README names what to install.
 */
const providerLinkedPackages = [...linkedPackages, ...providerTemplatePackages]

const packageDirectory = Effect.fn('package directory')(function* (name: string, anchors: ReadonlyArray<string> = []) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const exists = (directory: string) => fs.exists(path.join(directory, 'package.json')).pipe(Effect.orElseSucceed(() => false))
  const resolved = yield* Effect.try(() => import.meta.resolve(`${name}/package.json`)).pipe(
    Effect.catch(() => Effect.try(() => import.meta.resolve(name))),
    Effect.option,
  )
  if (Option.isSome(resolved)) {
    let directory = path.dirname(yield* path.fromFileUrl(new URL(resolved.value)).pipe(Effect.orDie))
    // `effect` resolves to a file under dist/: walk up to the directory that holds its package.json.
    while (!(yield* exists(directory))) {
      const parent = path.dirname(directory)
      if (parent === directory) return Option.none<string>()
      directory = parent
    }
    return Option.some(directory)
  }
  // Not a dependency of this plugin: a sibling of one it does have, by the unscoped name (`@notrecode/x` → `x`).
  for (const anchor of anchors) {
    const sibling = path.join(anchor, name.slice(name.indexOf('/') + 1))
    if (yield* exists(sibling)) return Option.some(sibling)
  }

  return Option.none<string>()
})

const failed = (message: string, hint: string) => new PluginOperationFailed({ message, hint })

const outputTail = 4000

/**
 * The tests a run says failed, each as vitest lists it in its own summary: `file > describe > test`, the file it was
 * declared in after it in brackets when it says so. That list stands above the error and the stack of every failure, so a
 * test that fails inside an effect pushes its own name past any tail of the output: the names are read from the whole run,
 * before the tail is taken, and a run whose failures it cannot read answers none and leaves the tail to say why.
 */
const failedTests = (output: string) =>
  output
    .split('\n')
    .filter(line => line.startsWith(' FAIL '))
    .map(line =>
      line
        .replace(/^ FAIL +/u, '')
        .replace(/ +\[ .+ \]$/u, '')
        .trim(),
    )
    .filter(name => name !== '')
    .filter((name, index, all) => all.indexOf(name) === index)

/** A folder's test run: what the operation that reports it answers, and the tests that failed, whatever their shape. */
export type TestRun = {
  readonly result: NonNullable<CreateResult['tests']>
  readonly failed: ReadonlyArray<string>
}

/**
 * Runs a plugin folder's tests with the vitest this notrecode resolves, on the runtime running notrecode. Bounded by
 * `timeout`. Also what `plugins.edit.apply` runs on a draft that carries a `test/` folder: a red check never goes live.
 */
export const runTests = Effect.fn('tests run')(function* (options: { readonly directory: string; readonly timeout: Duration.Input }) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const path = yield* Path.Path
  const host = yield* Host
  const vitest = yield* packageDirectory('vitest')
  if (Option.isNone(vitest)) return Option.none<TestRun>()
  const args = [path.join(vitest.value, 'vitest.mjs'), 'run', '--root', options.directory, '--reporter', 'dot']
  const run = Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(host.execPath, args, { cwd: options.directory, extendEnv: true, env: { CI: '1', NO_COLOR: '1' }, stdin: 'ignore' }),
      )
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )

      return { exitCode: Number(exitCode), output: `${stdout}${stderr}` }
    }),
  )
  const result = yield* run.pipe(
    Effect.timeoutOption(options.timeout),
    Effect.map(Option.getOrElse(() => ({ exitCode: -1, output: `timed out after ${Duration.format(Duration.fromInputUnsafe(options.timeout))}` }))),
    Effect.catch(error => Effect.succeed({ exitCode: -1, output: String(error) })),
    Effect.withSpan('plugin scaffold test', { attributes: { directory: options.directory } }),
  )

  return Option.some<TestRun>({
    result: {
      passed: result.exitCode === 0,
      exitCode: result.exitCode,
      command: [host.execPath, ...args],
      output: result.output.length > outputTail ? `…${result.output.slice(-outputTail)}` : result.output,
    },
    failed: failedTests(result.output),
  })
})

/** Writes the scaffold, links its dependencies and runs its tests. Activation is the caller's (`plugins.install`). */
export const scaffold = Effect.fn('plugin scaffold')(function* (options: {
  readonly input: CreateInput
  readonly directory: string
  readonly testTimeout: Duration.Input
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const input = options.input
  const directory = path.resolve(options.directory)
  const io = (error: { readonly message: string }) =>
    failed(`could not write the scaffold: ${error.message}`, `Check that ${directory} is writable, then retry.`)
  const existing = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []))
  if (existing.length > 0)
    return yield* failed(
      `${directory} already exists and is not empty`,
      `Pick another id or pass an empty \`directory\`; to reload an existing plugin after editing it, run \`notre plugins update ${input.id}\`.`,
    )
  const provider = input.template === 'provider'
  const operation = provider ? providerTemplateOperation(input.id) : (input.operation ?? `${input.id}.hello`)
  const description = input.description ?? (provider ? `An adapter for the ${input.id} CLI.` : `What ${input.id} does.`)
  const files = provider ? yield* providerTemplateFiles({ id: input.id, description }) : templateFiles({ id: input.id, operation, description })
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(directory, relative)
    yield* fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(Effect.mapError(io))
    yield* fs.writeFileString(target, content).pipe(Effect.mapError(io))
  }
  // The workspace layout (`packages/<name>`, `plugins/<name>`) beside the kernel this notrecode resolves: where the
  // provider template's two packages live when they are not dependencies of this plugin.
  const kernel = yield* packageDirectory('@notrecode/kernel')
  const anchors = Option.isNone(kernel) ? [] : [path.dirname(kernel.value), path.join(path.dirname(path.dirname(kernel.value)), 'plugins')]
  const packages = provider ? providerLinkedPackages : linkedPackages
  const resolved = yield* Effect.forEach(packages, name => Effect.map(packageDirectory(name, anchors), target => ({ name, target })))
  const links = resolved.flatMap(each => (Option.isSome(each.target) ? [{ name: each.name, target: each.target.value }] : []))
  yield* Effect.forEach(
    links,
    each => {
      const link = path.join(directory, 'node_modules', ...each.name.split('/'))
      return fs.makeDirectory(path.dirname(link), { recursive: true }).pipe(Effect.andThen(fs.symlink(each.target, link)), Effect.mapError(io))
    },
    { discard: true },
  )
  const tests = input.test === false ? Option.none<TestRun>() : yield* runTests({ directory, timeout: options.testTimeout })
  yield* Effect.annotateCurrentSpan({ id: input.id, files: Object.keys(files).length, links: links.length })

  return {
    directory,
    operation,
    files: Object.keys(files).map(relative => path.join(directory, relative)),
    links,
    tests: Option.map(tests, run => run.result).pipe(Option.getOrNull),
  }
})
