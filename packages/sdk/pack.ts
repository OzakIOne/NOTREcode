#!/usr/bin/env node
// Packs `@notrecode/sdk` into one `.tgz` a person can hand to somebody: the built bundle (`dist/index.mjs` and its
// chunks, `node build.ts`) and its declarations, under a manifest that points every entry at them. Nothing is
// published: the manifest keeps `private`, no registry is reached and the file stays in the ignored `.tmp/`.
// `node --run sdk:pack`, then `npm install <file>` (or `pnpm add <file>`) in an empty project (ask eg4c8fz9).
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Runtime, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const usage = `node --run sdk:pack [--out <dir>]

Builds the bundle, writes the manifest the archive carries (every entry points at dist/, and it keeps "private"), and
packs it with npm into <dir>, default .tmp/sdk-pack/. Hand the .tgz to someone; in an empty project:

  npm install <file>   or   pnpm add <file>

then \`import { connect, connectLocal, errorHint } from '@notrecode/sdk'\`. Nothing is published.`

/** A usage mistake: what to type instead. */
class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
}

/** A step that failed: no archive was written. */
class PackFailed extends Schema.TaggedError<PackFailed>()('PackFailed', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
}

/** The fields of the package's own manifest the archive carries over. */
const PackageManifest = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  license: Schema.String,
  private: Schema.Boolean,
})

/** The repository's root manifest, for the Node version the bundle needs. */
const RootManifest = Schema.Struct({ engines: Schema.Struct({ node: Schema.String }) })

/** One child's answer, red when it exited anything but 0. */
const run = (command: string, args: ReadonlyArray<string>, cwd: string, what: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner
        .spawn(ChildProcess.make(command, [...args], { cwd, extendEnv: true }))
        .pipe(Effect.mapError(() => new PackFailed({ message: `cannot start ${command}`, hint: `${what} needs ${command} on the PATH.` })))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )
      if (Number(exitCode) !== 0)
        return yield* new PackFailed({
          message: `${command} ${args.join(' ')} exited ${exitCode}: ${[stderr, stdout].filter(Boolean).join('\n').trim()}`,
          hint: what,
        })

      return { stdout, stderr }
    }),
  )

const parse = Effect.fn('sdk pack parse')(function* (args: ReadonlyArray<string>) {
  let out: string | undefined
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]
    const value = () => {
      const next = args[++index]
      return next === undefined ? Effect.fail(new UsageError({ message: `${flag} needs a value`, hint: usage })) : Effect.succeed(next)
    }
    switch (flag) {
      case '--':
        break
      case '--out':
        out = yield* value()
        break
      default:
        return yield* new UsageError({ message: `unknown argument ${flag}`, hint: usage })
    }
  }

  return out
})

const pack = Effect.fn('sdk pack')(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const out = yield* parse(yield* (yield* Stdio.Stdio).args)
  const packageRoot = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const root = path.resolve(packageRoot, '..', '..')
  const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PackageManifest))(yield* fs.readFileString(path.join(packageRoot, 'package.json')))
  const engines = (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RootManifest))(yield* fs.readFileString(path.join(root, 'package.json')))).engines
  if (!manifest.private)
    return yield* new PackFailed({
      message: `${manifest.name} is not private`,
      hint: 'This archive is handed out, never published: put "private": true back in packages/sdk/package.json.',
    })

  // The stage is what the archive is made of: the bundle, its declarations, and the manifest an outsider's package
  // manager reads. It carries no `workspace:*` specifier and no `scripts`: the build stays in the repository.
  const stage = path.join(root, '.tmp', 'sdk-pack', 'stage')
  const dist = path.join(stage, 'dist')
  yield* fs.remove(stage, { recursive: true, force: true })
  yield* fs.makeDirectory(stage, { recursive: true })
  yield* run('node', [path.join(packageRoot, 'build.ts'), '--out-dir', dist], packageRoot, 'The bundle did not build; `node packages/sdk/build.ts` prints why.')
  yield* fs.writeFileString(
    path.join(stage, 'package.json'),
    `${JSON.stringify(
      {
        name: manifest.name,
        version: manifest.version,
        private: manifest.private,
        license: manifest.license,
        type: 'module',
        engines,
        // `node` resolution reads `exports`; these two keep a project on the older `moduleResolution: node` working.
        main: './dist/index.mjs',
        types: './dist/index.d.mts',
        exports: {
          '.': { types: './dist/index.d.mts', default: './dist/index.mjs' },
          './bundled': { types: './dist/index.d.mts', default: './dist/index.mjs' },
        },
        files: ['dist', 'README.md', 'LICENSE'],
      },
      null,
      2,
    )}\n`,
  )
  yield* fs.copyFile(path.join(packageRoot, 'README.md'), path.join(stage, 'README.md'))
  yield* fs.copyFile(path.join(root, 'LICENSE'), path.join(stage, 'LICENSE'))

  const destination = out === undefined ? path.join(root, '.tmp', 'sdk-pack') : path.resolve(out)
  yield* fs.makeDirectory(destination, { recursive: true })
  const packed = yield* run('npm', ['pack', '--pack-destination', destination], stage, 'npm could not pack the stage; its output is above.')
  const archive = path.join(destination, packed.stdout.trim().split('\n').filter(Boolean).at(-1) ?? '')
  const written = yield* fs.stat(archive)
  const sizes = yield* Effect.forEach(
    ['package.json', 'README.md', 'LICENSE', ...(yield* fs.readDirectory(dist, { recursive: true })).map(name => path.join('dist', name))],
    name => fs.stat(path.join(stage, name)).pipe(Effect.map(entry => ({ name, entry }))),
  )
  const members = sizes.filter(({ entry }) => entry.type === 'File').map(({ name, entry }) => `${name}\t${Number(entry.size)} B`)

  yield* Console.log(
    [
      archive,
      `${(Number(written.size) / 1024).toFixed(0)} KiB, ${members.length} files:`,
      ...members,
      '',
      'Someone who never clones this repository:',
      `  npm install ${archive}`,
      `  pnpm add ${archive}`,
      "then `import { connect, connectLocal, errorHint } from '@notrecode/sdk'`.",
      'Nothing is published: the manifest keeps "private", and no registry was reached.',
    ].join('\n'),
  )
})

pack().pipe(
  Effect.catchTag('UsageError', error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.andThen(Effect.fail(error)))),
  Effect.catchTag('PackFailed', error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.andThen(Effect.fail(error)))),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
)
