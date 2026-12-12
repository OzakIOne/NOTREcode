import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, Exit, Fiber, FileSystem, Layer, Option, Path, Schema, Scope, Stream } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { LiveConfig, local, makeProjectTrust, type ProfileOptions, Runtime, runtimeInfo } from '../src/index.ts'
import { environment, platform } from './harness.ts'

/** The project lives inside this package so its plugin files resolve `@maocode/kernel` from `node_modules`. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.join(import.meta.dirname, '..', '.runtime', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  const pluginDirectory = path.join(project, '.maocode', 'plugins')
  yield* fs.makeDirectory(pluginDirectory, { recursive: true })
  yield* fs.makeDirectory(home, { recursive: true })
  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(root, { recursive: true })))
  const writeText = (file: string, text: string) => Effect.andThen(fs.makeDirectory(path.dirname(file), { recursive: true }), fs.writeFileString(file, text))
  const writeJson = (file: string, value: Schema.Json) => writeText(file, JSON.stringify(value))
  yield* writeText(
    path.join(pluginDirectory, 'hello.plugin.ts'),
    `import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
const say = defineOperation({ id: 'hello.say', kind: 'query', description: 'Says hello.', input: Schema.Struct({}), output: Schema.String })
export default definePlugin({ id: 'hello', version: '1.0.0', operations: [say], setup: Effect.succeed([contribute(say).impl({ name: 'hi', run: () => Effect.succeed('hi') })]) })
`,
  )
  return {
    home,
    project,
    trustFile: path.join(home, 'trust.json'),
    installation: (value: Schema.Json) => writeJson(path.join(home, 'config.json'), value),
    projectConfig: (value: Schema.Json) => writeJson(path.join(project, '.maocode', 'config.json'), value),
  }
})

/** The trust store of a second process on the same home: a one-shot `mao trust` in another terminal. */
const otherProcess = (home: string) => makeProjectTrust({ home, policy: { default: 'ask', reaskOnChange: true } }).pipe(Effect.provide(Digest.layerWebCrypto))

/** One runtime on `home`, as an entry point runs it. */
const session = <A, E>(options: {
  readonly home: string
  readonly profile: ProfileOptions
  readonly use: Effect.Effect<A, E, Kernel | LiveConfig | Runtime | FileSystem.FileSystem | Path.Path | Scope.Scope>
}) => options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

/** The next configuration apply, subscribed before `trigger` runs so the file watch is observed without a sleep. */
const nextApplied = <E, R>(trigger: Effect.Effect<unknown, E, R>) =>
  Effect.gen(function* () {
    const live = yield* LiveConfig
    const waiting = yield* Effect.forkScoped(Stream.runHead(live.applied), { startImmediately: true })
    yield* trigger
    return Option.getOrThrow(yield* Fiber.join(waiting))
  })

describe('trust file watch', () => {
  it.live(
    'a trust.json written by another process grants and revokes the project without a restart',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixture
        yield* dirs.installation({ approvals: { mode: 'full-auto' } })
        yield* dirs.projectConfig({ approvals: { mode: 'ask' } })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'once', watchConfig: true },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const other = yield* otherProcess(dirs.home)

            const booted = yield* kernel.invoke(runtimeInfo, {})
            assert.deepInclude(booted.trust, { status: 'untrusted' })
            assert.strictEqual(booted.approvals, 'full-auto', 'only the installation config applies before a grant')
            assert.notInclude(
              (yield* kernel.operations).map(operation => operation.id),
              'hello.say',
            )

            yield* nextApplied(other.grant({ project: dirs.project, confirm: true }))
            const granted = yield* kernel.invoke(runtimeInfo, {})
            assert.deepInclude(granted.trust, { status: 'trusted' })
            assert.strictEqual(granted.approvals, 'ask', 'the trusted project config re-applied without a restart')
            assert.strictEqual(yield* kernel.invokeEncoded('hello.say', {}), 'hi', 'the granted project plugin serves without a restart')

            yield* nextApplied(other.revoke({ project: dirs.project }))
            const revoked = yield* kernel.invoke(runtimeInfo, {})
            assert.deepInclude(revoked.trust, { status: 'untrusted' })
            assert.strictEqual(revoked.approvals, 'full-auto', 'the project config dropped with the grant')
            assert.isTrue(Exit.isFailure(yield* Effect.exit(kernel.invokeEncoded('hello.say', {}))), 'a revoke takes effect for the next call')
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots a local runtime and waits on a real file watch.
    10_000,
  )

  it.live(
    'an unreadable trust.json fails closed with a hint, and the project stops serving',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixture
        yield* dirs.installation({ approvals: { mode: 'full-auto' } })
        yield* dirs.projectConfig({ approvals: { mode: 'ask' } })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'once', watchConfig: true },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const other = yield* otherProcess(dirs.home)
            const fs = yield* FileSystem.FileSystem

            yield* nextApplied(other.grant({ project: dirs.project, confirm: true }))
            assert.deepInclude((yield* kernel.invoke(runtimeInfo, {})).trust, { status: 'trusted' })
            assert.strictEqual(yield* kernel.invokeEncoded('hello.say', {}), 'hi')

            // An unreadable store file: the next verdict must be "not trusted", not the last known one.
            yield* nextApplied(fs.chmod(dirs.trustFile, 0o000))

            const failed = yield* kernel.invoke(runtimeInfo, {})
            assert.deepInclude(failed.trust, { status: 'untrusted' })
            assert.include(failed.trust?.hint ?? '', 'trust.json', 'the hint names the store to fix or remove')
            assert.strictEqual(failed.approvals, 'full-auto', 'the project config dropped with the grant')
            assert.isTrue(Exit.isFailure(yield* Effect.exit(kernel.invokeEncoded('hello.say', {}))), 'an unreadable store fails closed for the next call')
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots a local runtime and waits on a real file watch.
    10_000,
  )
})
