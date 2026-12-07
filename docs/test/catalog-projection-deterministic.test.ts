import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The generated manifests are gitignored: `docs/site/src/generated/` is built, never checked in. A checkout that has not run
 * `node docs/src/main.ts build` yet reads them from the generator instead, which rebuilds them (its `dist` goes to a temporary
 * directory: the site tree only ever holds the gitignored `src/generated/`).
 */
const generatedManifest = (options: { readonly repo: string; readonly file: 'catalog.json' | 'catalog-projection.json'; readonly build?: boolean }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const built = path.join(options.repo, 'docs/site/src/generated', options.file)
    if (options.build !== true && (yield* fs.exists(built))) return yield* fs.readFileString(built)
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const host = yield* Host
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const out = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-docs-generated-' })
        // The build rewrites docs/reference first: point it at the checkout's own copy of that (a stale page would fail the
        // build of a commit that is not the one under test). The site tree keeps its gitignored `src/generated/` either way,
        // and only `dist` moves, so two builds never race on one output directory.
        const handle = yield* spawner.spawn(
          ChildProcess.make(
            host.execPath,
            [path.join(options.repo, 'docs/src/main.ts'), 'build', '--out-dir', out, '--reference-dir', path.join(options.repo, 'docs', 'reference')],
            {
              cwd: options.repo,
              stdin: 'ignore',
              env: { ASTRO_TELEMETRY_DISABLED: '1' },
              extendEnv: true,
            },
          ),
        )
        const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
          concurrency: 2,
        })
        const code = yield* handle.exitCode
        if (code !== 0) return yield* Effect.die(new Error(`node docs/src/main.ts build exited ${code}:\n${`${stdout}\n${stderr}`.slice(-2000)}`))
        return yield* fs.readFileString(path.join(built))
      }),
    )
  })

describe('catalog projection: the generated manifest', () => {
  it.live(
    'the generator writes the manifest deterministically: two fresh builds of the same checkout write the same bytes',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const path = yield* Path.Path
          const repo = path.resolve(import.meta.dirname, '..', '..')
          const before = yield* generatedManifest({ repo, file: 'catalog-projection.json', build: true })
          const after = yield* generatedManifest({ repo, file: 'catalog-projection.json', build: true })
          assert.match(before, /^\{\n {2}"version": 1,/u)
          assert.strictEqual(after, before)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    300_000,
  )
})
