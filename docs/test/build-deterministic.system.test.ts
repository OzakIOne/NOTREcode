import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const site = `${import.meta.dirname}/../site`

/** Run a node script to completion, failing with its output when it exits non-zero. */
const node = (options: { readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env?: Readonly<Record<string, string>> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make(host.execPath, options.args, {
          cwd: options.cwd,
          stdin: 'ignore',
          env: { ASTRO_TELEMETRY_DISABLED: '1', ...options.env },
          extendEnv: true,
        }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      const code = yield* handle.exitCode
      if (code !== 0) return yield* Effect.die(new Error(`${options.args.join(' ')} exited ${code}:\n${`${stdout}\n${stderr}`.slice(-2000)}`))
    }),
  )

const sameBytes = (left: Uint8Array, right: Uint8Array) => left.length === right.length && left.every((byte, index) => byte === right[index])

/** Every file under `root` with its bytes, by relative path. */
const tree = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files = (yield* fs.readDirectory(root, { recursive: true })).sort()
    const entries = yield* Effect.forEach(files, file => Effect.map(fs.stat(path.join(root, file)), info => (info.type === 'File' ? [file] : [])))
    return yield* Effect.forEach(entries.flat(), file => Effect.map(fs.readFile(path.join(root, file)), bytes => [file, bytes] as const))
  })

describe('docs build', () => {
  // Two `astro build`s of the whole site (130+ pages, Pagefind), plus the generator once when the content is missing:
  // a minute on a loaded machine.
  it.live(
    'is deterministic: two builds of the same content write the same bytes, search index included',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        if (!(yield* fs.exists(path.join(site, 'src', 'content', 'docs', 'index.md'))))
          yield* node({ args: [path.join(site, '..', 'src', 'main.ts'), 'build'], cwd: path.join(site, '..', '..') })
        const first = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-docs-a-' })
        const second = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-docs-b-' })
        const astro = path.join(site, '..', 'node_modules', 'astro', 'bin', 'astro.mjs')
        yield* node({ args: [astro, 'build'], cwd: site, env: { NOTRECODE_DOCS_OUT_DIR: first } })
        yield* node({ args: [astro, 'build'], cwd: site, env: { NOTRECODE_DOCS_OUT_DIR: second } })
        const left = yield* tree(first)
        const right = yield* tree(second)
        assert.deepStrictEqual(
          right.map(([file]) => file),
          left.map(([file]) => file),
        )
        assert.isAbove(left.length, 100)
        const different = left.filter(([, bytes], index) => !sameBytes(bytes, right[index]?.[1] ?? new Uint8Array())).map(([file]) => file)
        assert.deepStrictEqual(different, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    300_000,
  )
})
