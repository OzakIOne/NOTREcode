import { Config, Console, Effect, Option, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { LkgData } from './data.ts'
import { shellQuote } from './process.ts'
import { LkgStore } from './store.ts'

/** Set by the launcher (shim or fallback) in the build it starts, so that build knows it is the fallback. */
const launchedId = Effect.map(
  Config.option(Config.String('NOTRECODE_LKG_ID')),
  Option.filter(id => id.length > 0),
)

const describeError = (error: unknown) => (error instanceof Error ? (error.stack ?? error.message) : String(error))

/**
 * `mao` crashed before it dispatched a command (a module that fails to load or evaluate, a broken entry layer). Says so,
 * names the last known good build with the exact command to run it, and with `autoFallback` runs it with the same
 * arguments. Nothing was dispatched yet, so running the command again cannot repeat a side effect. Returns the exit code.
 */
export const recoverFromBootFailure = Effect.fn('lkg boot fallback')(function* (error: unknown) {
  yield* Console.error(`error: mao failed to start before running a command: ${describeError(error)}`)
  const paths = yield* LkgStore.paths()
  const args = yield* (yield* Stdio.Stdio).args
  const launched = yield* launchedId
  if (Option.isSome(launched)) {
    yield* Console.error(
      `hint: this is last known good ${launched.value} and it failed too; write another id from ${paths.versions} into ${paths.current}, or run a build from sources: node apps/cli/src/main.ts ${shellQuote(args)}`,
    )
    return 1
  }
  const current = yield* LkgStore.readCurrent(paths)
  const manifest = Option.isSome(current) ? yield* LkgStore.readManifest({ paths, id: current.value }) : Option.none()
  if (Option.isNone(manifest)) {
    yield* Console.error(
      'hint: there is no last known good build to fall back on yet. Fix the build (or run it from sources: node apps/cli/src/main.ts …), then pin it with `mao lkg promote` so the next failure has one.',
    )
    return 1
  }
  const settings = yield* LkgStore.readSettings(paths)
  if (!settings.autoFallback) {
    yield* Console.error(
      `hint: run last known good ${manifest.value.id} (mao ${manifest.value.version}) with: mao-lkg ${shellQuote(args)}  (or ${paths.shim}; \`mao-lkg lkg config --auto-fallback on\` does this automatically)`,
    )
    return 1
  }
  yield* Console.error(`mao: falling back to last known good ${manifest.value.id} (mao ${manifest.value.version}, lkg autoFallback)`)
  const launch = yield* LkgStore.launchCommand({ paths, manifest: manifest.value })
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make(launch.command, [...launch.args, ...args], {
      env: { NOTRECODE_HOME: paths.home, NOTRECODE_LKG_ROOT: paths.root, NOTRECODE_LKG_ID: manifest.value.id },
      extendEnv: true,
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    }),
  )
  return Number(exitCode)
})

/**
 * In the build the launcher started: warns on stderr when the installation's data has migrations this build does not
 * know (the main build migrated past it). A warning, not a refusal: the fallback is for emergencies, and most commands
 * never touch the newer tables. Silent outside the launcher, so a normal start pays nothing.
 */
export const warnWhenDataIsNewer = Effect.gen(function* () {
  const launched = yield* launchedId
  if (Option.isNone(launched)) return
  const paths = yield* LkgStore.paths()
  const manifest = yield* LkgStore.readManifest({ paths, id: launched.value })
  if (Option.isNone(manifest)) return
  const data = yield* LkgData.readMigrations(yield* LkgData.liveDatabase(paths.home))
  yield* Effect.forEach(LkgData.dataWarning({ manifest: manifest.value, data }), line => Console.error(line), { discard: true })
}).pipe(Effect.catchCause(cause => Console.error(`warning: could not compare this build with the installation's data (${cause})`)))
