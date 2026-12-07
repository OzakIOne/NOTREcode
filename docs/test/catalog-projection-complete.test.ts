import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { CatalogProjection as CatalogProjectionSchema } from '../src/catalog-projection.ts'
import type { CatalogData } from '../src/catalog.ts'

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

describe('catalog projection: the real docs catalog', () => {
  it.live(
    'the real docs catalog is complete: every entry has its page, use cases, a projectable manifest and present artifacts',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repo = path.resolve(import.meta.dirname, '..', '..')
        // A fresh build: a manifest left in the gitignored tree may come from another commit this checkout held before (the
        // lander's worktree reads the previous line's), naming artifacts this commit renamed or never had.
        const generated = yield* generatedManifest({ repo, file: 'catalog-projection.json', build: true })
        const projection = yield* Schema.decodeUnknownEffect(CatalogProjectionSchema)(JSON.parse(generated))
        // SAFETY: the generator writes catalog.json from Catalog.data, so it holds exactly CatalogData.
        const catalog = JSON.parse(yield* generatedManifest({ repo, file: 'catalog.json' })) as CatalogData
        // A generated manifest older than the shape it decodes with is a stale export: rebuild it, never hand-edit it.
        assert.strictEqual(projection.version, 1, 'run node docs/src/main.ts build after appending catalog-projection.json')
        assert.strictEqual(projection.entries.length, catalog.plugins.length, 'one projection entry per built-in')
        assert.isAbove(catalog.plugins.length, 50, 'the registry lists the built-ins')
        for (const entry of catalog.plugins) {
          const projected = projection.entries.find(candidate => candidate.id === entry.id)
          assert.isDefined(projected, `${entry.id} is projected`)
          if (projected === undefined) continue
          assert.isString(projected.pitch, `${entry.id} has a pitch`)
          assert.isNotEmpty(projected.useCases, `${entry.id} has use cases`)
          assert.isString(projected.readme, `${entry.id} names its README`)
          assert.isFalse(projected.missing.includes('description'), `${entry.id} is described`)
        }
        for (const media of projection.media) {
          assert.isTrue(yield* fs.exists(path.join(repo, media.path)), `${media.path} exists`)
          assert.isAbove(media.bytes, 0)
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    240_000,
  )
})
