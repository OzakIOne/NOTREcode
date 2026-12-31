import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { readDistribution } from '../distribution.ts'
import { PluginIndexBuild } from '../plugin-index-build.ts'

/**
 * The floor in tooling/composition/README.md: each slim surface is built from its profile document
 * (`node apps/cli/build.ts --profile <surface>`) into a bundle whose plugin index names only that surface's packages, the
 * bundle boots from a directory with no `node_modules` (a left-out package is exactly one that is not installed), and on
 * each CLI row of that floor it loads no more of itself than the full build beside it. How long that takes and how much
 * memory it holds depends on the machine's load: `verification/bench/slim-distribution/measure.ts` measures both.
 *
 * Rows M1 (plans/work/solo-and-team.md) adds or redefines go in `surfaces`.
 */
/**
 * The CLI rows of the floor a Node bundle can show: cold start and help. A read boot (`threads list`) is not a row
 * yet: the chunk it loads imports `@notrecode/relay` statically, which neither surface names (the `static imports outside
 * the surface` row lists every such package).
 */
const starts = [['--version'], ['--help']] as const

const surfaces = [
  { name: 'core', boots: starts },
  { name: 'minimal-distribution', boots: starts },
] as const

/** A static `import … from "@notrecode/x…"` or bare `import "@notrecode/x…"` in minified output; `import("…")` is not one. */
const staticImport = /(?:\bfrom|\bimport)\s*"(@notrecode\/[a-z0-9-]+)[/"]/gu

const decodeIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(PluginIndexBuild.ReleaseIndex))

/** What Node writes to `NODE_V8_COVERAGE` as a process ends: every script it ran, by URL. */
const decodeScripts = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ result: Schema.Array(Schema.Struct({ url: Schema.String })) })))

const node = (options: { readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env?: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(
        ChildProcess.make(globalThis.process.execPath, [...options.args], { cwd: options.cwd, env: options.env, extendEnv: true, stdin: 'ignore' }),
      )
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )

      return { stdout, stderr, exitCode: Number(exitCode) }
    }),
  )

describe('a slim distribution built from its profile document', () => {
  // reason: bundles the CLI with rolldown once per surface plus the full build, then boots each one; a loaded fleet host takes several times the 4 s a bundle takes on an idle one
  it.live(
    'ships only its surface, boots, and loads no more of itself at a start than the full build',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = path.resolve(yield* path.fromFileUrl(new URL('../../../', import.meta.url)))
          const distribution = yield* readDistribution({ root })
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-slim-distribution-' })
          const cwd = path.join(scratch, 'cwd')
          yield* fs.makeDirectory(cwd)

          const build = Effect.fn('slim distribution build')(function* (name: string, profile: ReadonlyArray<string>, source = root) {
            const dist = path.join(scratch, name)
            // Keep build.ts relative to the scratch manifest while its imports resolve to the checkout.
            const flags = source === root ? [] : ['--preserve-symlinks-main']
            const built = yield* node({
              args: [...flags, path.join(source, 'apps/cli/build.ts'), '--no-binaries', '--no-web', ...profile, '--out-dir', dist],
              cwd: source,
            })
            assert.strictEqual(built.exitCode, 0, `build ${name}: ${built.stderr}`)
            const chunks = (yield* fs.readDirectory(path.join(dist, 'chunks')))
              .filter(file => file.endsWith('.mjs'))
              .map(file => path.join(dist, 'chunks', file))
            // `notre.mjs` only imports the build's own entry (`notre-<build>.mjs`), which holds the code.
            const entries = (yield* fs.readDirectory(dist)).filter(file => /^notre(?:-[\w-]+)?\.mjs$/u.test(file))
            assert.lengthOf(entries, 2, `build ${name}: \`notre.mjs\` and the build's own entry`)
            const files = [...entries.map(file => path.join(dist, file)), ...chunks]
            const sizes = yield* Effect.forEach(files, file => Effect.map(fs.stat(file), info => Number(info.size)))
            const texts = yield* Effect.forEach(files, file => fs.readFileString(file))

            return {
              name,
              dist,
              index: yield* decodeIndex(yield* fs.readFileString(path.join(dist, 'plugin-index.json'))),
              chunks: chunks.length,
              bytes: sizes.reduce((sum, size) => sum + size, 0),
              /** Plugin packages the bundle imports statically but does not carry: a boot that loads one such chunk fails. */
              staticImports: [...new Set(texts.flatMap(text => Array.from(text.matchAll(staticImport), match => match[1] ?? '')))].sort(),
            }
          })
          type Bundle = Effect.Success<ReturnType<typeof build>>

          /** The files of its own a bundle ran for one command, and their bytes: the same on an idle host and a loaded one. */
          const start = Effect.fn('slim distribution start')(function* (bundle: Bundle, args: ReadonlyArray<string>) {
            const said = `${bundle.name} notre ${args.join(' ')}`
            const coverage = yield* fs.makeTempDirectoryScoped({ directory: scratch, prefix: 'scripts-' })
            const ran = yield* node({
              args: [path.join(bundle.dist, 'notre.mjs'), ...args],
              cwd,
              env: {
                NOTRECODE_HOME: path.join(scratch, `home-${bundle.name}`),
                NOTRECODE_PROJECT: cwd,
                NOTRECODE_LKG_ID: '',
                NO_COLOR: '1',
                NODE_V8_COVERAGE: coverage,
              },
            })
            assert.strictEqual(ran.exitCode, 0, `${said}: ${ran.stderr}`)
            assert.notInclude(ran.stderr, 'Cannot find package', `${said} reached a package it does not ship`)
            const reports = yield* Effect.forEach(yield* fs.readDirectory(coverage), file =>
              Effect.flatMap(fs.readFileString(path.join(coverage, file)), decodeScripts),
            )
            const own = yield* path.toFileUrl(`${yield* fs.realPath(bundle.dist)}${path.sep}`)
            const urls = new Set(reports.flatMap(report => report.result.map(script => script.url)).filter(url => url.startsWith(own.href)))
            assert.isNotEmpty([...urls], `${said}: Node reports the files it ran`)
            const sizes = yield* Effect.forEach(urls, url =>
              Effect.flatMap(path.fromFileUrl(new URL(url)), file => Effect.map(fs.stat(file), info => Number(info.size))),
            )

            // `apps/cli/src/main.ts` answers it from its arguments alone: `notre.mjs`, then the build's own entry.
            if (args[0] === '--version')
              assert.deepStrictEqual(
                [...urls].filter(url => url.includes('/chunks/')),
                [],
                `${said} loads no chunk`,
              )

            return { files: urls.size, bytes: sizes.reduce((sum, size) => sum + size, 0) }
          })

          const full = yield* build('full', [])
          // A distribution author can point an existing surface at their own profile. Give the build
          // its own manifest without ever swapping files in the checkout.
          const source = path.join(scratch, 'source')
          const runtime = path.join(source, 'packages/runtime')
          yield* fs.makeDirectory(runtime, { recursive: true })
          for (const file of ['apps', 'tooling', 'plugins', 'packs', 'node_modules', 'package.json', 'packages/plugin-host', 'packages/runtime/src']) {
            yield* fs.symlink(path.join(root, file), path.join(source, file))
          }
          const minimal = distribution.surfaces.get('minimal-distribution') ?? []
          const extra = full.index.entries.find(entry => !minimal.includes(entry.package))
          assert.isDefined(extra)
          const packages = [...minimal, extra.package]
          yield* fs.writeFileString(
            path.join(runtime, 'distribution.json'),
            JSON.stringify({
              format: 'notrecode.distribution',
              version: 1,
              packages,
              profiles: { default: 'custom.json', 'minimal-distribution': 'custom.json' },
            }),
          )
          yield* fs.writeFileString(
            path.join(runtime, 'custom.json'),
            JSON.stringify({ format: 'notrecode.profile', version: 1, name: 'custom', packages }),
          )
          const custom = yield* build('custom', ['--profile', 'minimal-distribution'], source)
          const expected = full.index.entries.filter(entry => packages.includes(entry.package))
          assert.deepStrictEqual(
            custom.index.entries.map(entry => entry.package).sort(),
            expected.map(entry => entry.package).sort(),
            'the custom profile selects exactly its built-in packages',
          )
          for (const args of starts) yield* start(custom, args)

          // Every row is measured before any is judged, so one run reports the whole table.
          const rows = Array.of<string>()
          const heavier = Array.of<string>()
          const judge = (row: string, measure: string, slim: number, full: number) => {
            rows.push(`${row}\t${measure} ${slim} / ${full}`)
            if (slim > full) heavier.push(`${row}: ${measure} ${slim} against the full build's ${full}`)
          }
          for (const { name: surface, boots } of surfaces) {
            const keep = new Set(distribution.surfaces.get(surface) ?? [])
            assert.isNotEmpty([...keep], `packages/runtime/profiles/${surface}.json names its packages`)
            const slim = yield* build(surface, ['--profile', surface])

            const entries = slim.index.entries.map(entry => entry.package)
            assert.isNotEmpty(entries, `${surface}: the bundle embeds its surface's built-in entries`)
            assert.deepStrictEqual(
              [...new Set([...entries, ...slim.index.commands.map(row => row.package)])].filter(name => !keep.has(name)).sort(),
              [],
              `${surface}: the plugin index names a package outside packages/runtime/profiles/${surface}.json`,
            )
            assert.isBelow(slim.chunks, full.chunks, `${surface}: chunk count`)
            assert.isBelow(slim.bytes, full.bytes, `${surface}: bundle bytes`)
            const missing = slim.staticImports.filter(name => !keep.has(name))
            rows.push(`${surface}: static imports outside the surface\t${missing.join(' ') || 'none'}`)
            rows.push(`${surface}: bundle\tchunks ${slim.chunks} / ${full.chunks}\tbytes ${slim.bytes} / ${full.bytes}`)

            for (const args of boots) {
              const loaded = { slim: yield* start(slim, args), full: yield* start(full, args) }
              const row = `${surface}: notre ${args.join(' ')}`
              judge(row, 'files loaded', loaded.slim.files, loaded.full.files)
              judge(row, 'bytes loaded', loaded.slim.bytes, loaded.full.bytes)
            }
          }
          console.log(rows.map(row => `slim-distribution\t${row}`).join('\n'))
          assert.deepStrictEqual(heavier, [], 'a slim build loads more at a start than the full build')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    600_000,
  )
})
