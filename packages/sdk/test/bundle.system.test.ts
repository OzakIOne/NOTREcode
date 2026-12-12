import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const packageRoot = new URL('../', import.meta.url)

const run = (args: ReadonlyArray<string>, options: { readonly cwd: string; readonly env?: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(ChildProcess.make('node', [...args], { cwd: options.cwd, env: options.env ?? {}, extendEnv: true }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )
      return { stdout, stderr, exitCode }
    }),
  )

const script = `import { connectLocal } from './dist/index.mjs'
const maocode = connectLocal({ project: null })
const created = await maocode.threads.create({ title: 'from the bundle' })
const listed = await maocode.threads.list({})
await maocode.close()
console.log(JSON.stringify({ created: created.title, listed: listed.threads.map(thread => thread.title) }))
`

describe('@maocode/sdk/bundled', () => {
  it.live(
    'builds one self-contained bundle whose connectLocal() boots the runtime and answers calls',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* path.fromFileUrl(packageRoot)
          const work = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-sdk-bundle-' })

          const built = yield* run([path.join(root, 'build.ts'), '--out-dir', path.join(work, 'dist')], { cwd: root })
          assert.strictEqual(built.exitCode, 0, [built.stderr, built.stdout].filter(Boolean).join('\n'))

          // Self-contained: Effect and the workspace are inside the bundle (the run below is from a temp directory with no
          // node_modules above it, so any other package import would fail to resolve there).
          const chunks = yield* fs.readDirectory(path.join(work, 'dist', 'chunks'))
          const sources = yield* Effect.forEach(['index.mjs', ...chunks.map(name => path.join('chunks', name))], name =>
            fs.readFileString(path.join(work, 'dist', name)),
          )
          const imported = sources.flatMap(text => [...text.matchAll(/(?:from|import)"([^"]+)"/gu)].map(match => match[1] ?? ''))
          const bundle = sources.join('\n')
          assert.match(bundle, /import\s*\(\s*["'`]@number0\/iroh["'`]\s*\)/u, 'the optional native binding stays a runtime import')
          assert.notMatch(bundle, /iroh\.[a-z0-9-]+\.node/u)
          assert.deepStrictEqual(
            imported.filter(specifier => /^(?:effect|@effect\/|@maocode\/)/u.test(specifier)),
            [],
          )

          yield* fs.writeFileString(path.join(work, 'first-call.mjs'), script)
          const ran = yield* run([path.join(work, 'first-call.mjs')], { cwd: work, env: { NOTRECODE_HOME: path.join(work, 'home') } })
          assert.strictEqual(ran.exitCode, 0, ran.stderr)
          const output = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Struct({ created: Schema.String, listed: Schema.Array(Schema.String) })),
          )(ran.stdout.trim().split('\n').at(-1) ?? '')
          assert.deepStrictEqual(output, { created: 'from the bundle', listed: ['from the bundle'] })
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // A rolldown build of the runtime and its built-ins, then one Node process that boots it.
    120_000,
  )
})
