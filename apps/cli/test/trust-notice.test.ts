import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** Logs one INFO and one WARN when its generation is set up. */
const loggy = `import { definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'
export default definePlugin({
  id: 'loggy',
  version: '1.0.0',
  operations: [],
  setup: Effect.gen(function* () {
    yield* Effect.logInfo('loggy info: never in CLI output')
    yield* Effect.logWarning('loggy warn: run mao plugins list')
    return []
  }),
})
`

describe('normal CLI output', () => {
  it.live(
    'never prints an INFO record, while a WARN with its recovery command still shows on stderr',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        // Inside the package, so the plugin file's bare imports resolve from this package's node_modules.
        const root = path.join(import.meta.dirname, '..', '.runtime', `trust-notice-${Date.now()}-${Math.random().toString(36).slice(2)}`)
        const home = path.join(root, 'home')
        const project = path.join(root, 'project')
        yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(root, { recursive: true })))
        yield* fs.makeDirectory(path.join(home, 'plugins'), { recursive: true })
        yield* fs.makeDirectory(project, { recursive: true })
        yield* fs.writeFileString(path.join(home, 'plugins', 'loggy.plugin.ts'), loggy)
        const child = yield* spawner.spawn(
          ChildProcess.make('node', [path.join(import.meta.dirname, '..', 'src', 'main.ts'), 'plugins', 'list'], {
            env: { NOTRECODE_HOME: home, NOTRECODE_PROJECT: project },
            extendEnv: true,
            killSignal: 'SIGKILL',
          }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        assert.strictEqual(exitCode, 0, stderr)
        assert.include(stdout, 'loggy')
        assert.notInclude(stderr, 'INFO')
        assert.include(stderr, 'loggy warn: run mao plugins list')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer))),
    // One source CLI process: ~2 s to start and load the plugin.
    30_000,
  )
})
