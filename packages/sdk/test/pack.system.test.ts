import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Config, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** The one field of the packed manifest this proof reads: the archive's own `private`. */
const ArchivedManifest = Schema.Struct({ private: Schema.Boolean })

/**
 * A person hands `@notrecode/sdk` to somebody who never clones the repository: one `.tgz`, `npm install` (or `pnpm add`)
 * in an empty project, and `@notrecode/sdk` types their script. Nothing is published: the archive's manifest keeps
 * `private` and no registry is reached (ask eg4c8fz9).
 */

/** The rolldown build of the runtime and its built-ins, then two installs and four compiles. */
const packTimeout = 180_000

const tsconfig = JSON.stringify({
  compilerOptions: { target: 'ESNext', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, types: [] },
  include: ['consumer.ts'],
})

const goodConsumer = `import { connect, connectLocal, errorHint, Unauthenticated, type BundledClient, type BundledLocalOptions } from '@notrecode/sdk'

const options: BundledLocalOptions = { project: null }
const local: BundledClient = connectLocal(options)
const listed = await local.call('threads.list', {})
const titles: ReadonlyArray<string> = listed.threads.map(thread => thread.title)
const remote = await connect('ws://127.0.0.1:1', { token: 'x' }).catch((error: unknown) => {
  if (error instanceof Unauthenticated) return errorHint({ error, channel: 'sdk' })
  throw error
})
for await (const event of local.stream('threads.watch', {})) void event
await local.close()
export { remote, titles }
`

const badConsumer = `import { connectLocal } from '@notrecode/sdk'

await connectLocal().call('threads.create', { title: 42 })
`

const run = (command: string, args: ReadonlyArray<string>, cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(ChildProcess.make(command, [...args], { cwd, extendEnv: true }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )

      return { stdout, stderr, exitCode: Number(exitCode), said: [stderr, stdout].filter(Boolean).join('\n') }
    }),
  )

/** The repository's own compiler, as `test/bundled-types.system.test.ts` runs it: one native checker, no workspace. */
const compile = (directory: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const root = yield* path.fromFileUrl(new URL('../../..', import.meta.url))
    return yield* run(path.join(root, 'node_modules/.bin/tsrs'), ['--noEmit', '-p', path.join(directory, 'tsconfig.json')], directory)
  })

/** A project with no workspace above it: what the person who receives the `.tgz` starts from. */
const emptyProject = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(directory, 'package.json'), JSON.stringify({ name: 'sdk-consumer', private: true, type: 'module' }))
    yield* fs.writeFileString(path.join(directory, 'tsconfig.json'), tsconfig)
    yield* fs.writeFileString(path.join(directory, 'consumer.ts'), goodConsumer)
  })

describe('@notrecode/sdk as one .tgz', () => {
  it.live(
    'packs the bundle and its declarations into an archive an empty project installs and typechecks, and a declaration reaching outside it fails',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* path.fromFileUrl(new URL('../../..', import.meta.url))
          const work = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-sdk-pack-' })
          const out = path.join(work, 'out')

          const pack = yield* run('node', [path.join(root, 'packages/sdk/pack.ts'), '--out', out], root)
          assert.strictEqual(pack.exitCode, 0, pack.said)

          const archives = (yield* fs.readDirectory(out)).filter(name => name.endsWith('.tgz'))
          assert.lengthOf(archives, 1, `the pack wrote one archive into ${out}: ${pack.said}`)
          const archive = path.join(out, archives[0] ?? '')
          assert.strictEqual(pack.stdout.split('\n')[0], archive, 'the pack prints the path to hand on')

          const members = (yield* run('tar', ['-tzf', archive], work)).stdout
            .split('\n')
            .map(name => name.trim())
            .filter(name => name !== '')
          assert.deepStrictEqual(
            members.filter(name => !/^package\/dist\/(?:chunks\/[^/]+\.mjs|index\.mjs)$/u.test(name)).sort(),
            [
              'package/LICENSE',
              'package/README.md',
              'package/dist/generated/operations.d.mts',
              'package/dist/index.d.mts',
              'package/dist/registry.d.mts',
              'package/package.json',
            ].sort(),
          )
          assert.isAbove(members.length, 6, 'the bundle keeps its chunks')
          assert.deepStrictEqual(
            members.filter(name => /\.map$|\.tsbuildinfo$|\.tgz$|(?:^|\/)(?:src|test|node_modules)\//u.test(name)),
            [],
            'the archive carries no map, no state file, no source and nothing installed',
          )

          const unpacked = path.join(work, 'unpacked')
          yield* fs.makeDirectory(unpacked, { recursive: true })
          const extracted = yield* run('tar', ['-xzf', archive, '-C', unpacked], work)
          assert.strictEqual(extracted.exitCode, 0, extracted.said)

          // Nothing of this machine travels with it: no local path, no source map, no credential shape.
          const home = yield* Config.String('HOME').pipe(Config.withDefault(''))
          const escape = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&')
          const files = yield* fs.readDirectory(unpacked, { recursive: true })
          const contents = yield* Effect.forEach(
            files.filter(name => /\.(?:json|md|mjs|d\.mts)$/u.test(name)),
            name => fs.readFileString(path.join(unpacked, name)).pipe(Effect.map(text => ({ name, text }))),
          )
          const leaks = contents.flatMap(({ name, text }) =>
            [
              { what: 'a source map pointer', pattern: /sourceMappingURL/u },
              { what: 'a file URL', pattern: /file:\/\/\//u },
              { what: 'a credential shape', pattern: /sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16}/u },
              { what: "this machine's home directory", pattern: new RegExp(home === '' ? '(?!)' : escape(home), 'u') },
              { what: 'this checkout', pattern: new RegExp(escape(root), 'u') },
              { what: 'the scratch directory', pattern: new RegExp(escape(work), 'u') },
            ]
              .filter(({ pattern }) => pattern.test(text))
              .map(({ what }) => `${name}: ${what}`),
          )
          assert.deepStrictEqual(leaks, [], 'nothing of this machine travels with the archive')

          const manifest = yield* fs.readFileString(path.join(unpacked, 'package/package.json'))
          assert.strictEqual(
            (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ArchivedManifest))(manifest)).private,
            true,
            'nothing is published: the manifest stays private',
          )
          assert.notInclude(manifest, 'workspace:', 'a workspace specifier cannot be installed outside the repository')
          assert.notInclude(manifest, '"dependencies"', 'the bundle carries what it needs')

          // npm, in a project with nothing else installed.
          const npm = path.join(work, 'npm-consumer')
          yield* emptyProject(npm)
          const installedWithNpm = yield* run('npm', ['install', archive, '--no-audit', '--no-fund'], npm)
          assert.strictEqual(installedWithNpm.exitCode, 0, installedWithNpm.said)
          const good = yield* compile(npm)
          assert.strictEqual(good.exitCode, 0, good.said)

          yield* fs.writeFileString(path.join(npm, 'consumer.ts'), badConsumer)
          const bad = yield* compile(npm)
          assert.notStrictEqual(bad.exitCode, 0, 'the registry types the id, so a wrong input must not compile')
          assert.match(bad.said, /consumer\.ts/u)

          // pnpm reads the same tarball.
          const pnpm = path.join(work, 'pnpm-consumer')
          yield* emptyProject(pnpm)
          const installedWithPnpm = yield* run('pnpm', ['add', archive, '--ignore-scripts'], pnpm)
          assert.strictEqual(installedWithPnpm.exitCode, 0, installedWithPnpm.said)
          const withPnpm = yield* compile(pnpm)
          assert.strictEqual(withPnpm.exitCode, 0, withPnpm.said)

          // The proof bites: a declaration that reaches a package the archive neither carries nor lists stops the consumer.
          const registry = path.join(npm, 'node_modules/@notrecode/sdk/dist/registry.d.mts')
          const declaration = yield* fs.readFileString(registry)
          yield* fs.writeFileString(registry, `${declaration}\nexport type Tampered = import('effect').Scope\n`)
          const tampered = yield* compile(npm)
          assert.notStrictEqual(tampered.exitCode, 0, 'the archive lists no dependency, so a declaration may import none')
          assert.match(tampered.said, /Cannot find module 'effect'/u)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    packTimeout,
  )
})
