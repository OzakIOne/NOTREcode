import { Host } from '@maocode/host'
import { installationHomeOf, lastQueryRouteFile, type QueryRouteReason, readFileSettings } from '@maocode/runtime-contracts/cli-settings'
import { Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { projectPath } from '../project.ts'
import { buildKey } from './build-id.ts'
import { envKey } from './environment.ts'
import { asksOtherBoot, sharedServerMode } from './setting.ts'
import { decodeServerFile, slotPaths, writeAtomic } from './slot.ts'

/**
 * Where a one-shot query runs: the address and token of a running shared daemon (its URL already names this command's
 * project), or in-process with the reason, which `mao doctor` reports for the last query.
 */
export type QueryRoute =
  | { readonly _tag: 'Daemon'; readonly url: string; readonly token: string }
  | { readonly _tag: 'InProcess'; readonly reason: Exclude<QueryRouteReason, 'daemon' | 'fallback'> }

const inProcess = (reason: Exclude<QueryRouteReason, 'daemon' | 'fallback'>): QueryRoute => ({ _tag: 'InProcess', reason })

const readText = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(file)
  }).pipe(Effect.option)

/** This command's installation home and the environment its slot is keyed by, as the daemon that serves it saw them. */
const installation = Effect.gen(function* () {
  const path = yield* Path.Path
  const host = yield* Host
  const env = { ...(yield* host.env) }
  const configuredHome = yield* Config.option(Config.String('NOTRECODE_HOME'))
  const configuredUserHome = yield* Config.option(Config.String('HOME'))
  if (Option.isSome(configuredHome)) env.NOTRECODE_HOME = configuredHome.value
  if (Option.isSome(configuredUserHome)) env.HOME = configuredUserHome.value
  return { home: installationHomeOf({ env, path }), env }
})

/**
 * Where a one-shot query runs instead of booting a runtime: `cli.queriesViaDaemon` is on (the default since the owner
 * agreed, 2026-12-06: plans/03-harness.md keeps one-shot mutations in-process), the shared server is not `off`, the
 * invocation asks for the boot the daemon runs (no `--safe`, profile or LKG rollback), and a daemon of this exact build,
 * home and secret set already published its slot. Nothing is started and nothing is written: no key, no slot, no
 * daemon; the caller falls back in-process when the call cannot reach it.
 */
export const queryRoute: Effect.Effect<QueryRoute, never, FileSystem.FileSystem | Path.Path> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { home, env } = yield* installation
  if (home === undefined) return inProcess('no-daemon')
  const settings = yield* readFileSettings({ home }).pipe(
    Effect.map(read => read.settings.cli),
    Effect.orElseSucceed(() => undefined),
  )
  if (settings?.queriesViaDaemon === false) return inProcess('setting-off')
  if (yield* asksOtherBoot) return inProcess('other-boot')
  const mode = sharedServerMode({
    env: Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_SHARED_SERVER'))),
    file: settings?.sharedServer,
  })
  if (mode === 'off') return inProcess('shared-server-off')
  // The slot name derives from the home's key; a home with no key has never run a daemon, and a read never creates one.
  const key = yield* fs.readFile(path.join(home, 'servers', 'key')).pipe(Effect.option)
  if (Option.isNone(key) || key.value.length !== 32) return inProcess('no-daemon')
  const paths = yield* slotPaths({ home, build: yield* buildKey, envKey: yield* envKey({ key: key.value, env }) })
  const server = Option.flatMap(yield* readText(paths.serverFile), text =>
    Option.flatMap(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(text), decodeServerFile),
  )
  const token = Option.filter(
    Option.map(yield* readText(paths.token), text => text.trim()),
    text => text.length > 0,
  )
  const project = yield* Effect.flatMap(projectPath, cwd => fs.realPath(cwd)).pipe(Effect.option)
  if (Option.isNone(server) || Option.isNone(token) || Option.isNone(project)) return inProcess('no-daemon')
  return { _tag: 'Daemon', url: `${server.value.url}?project=${encodeURIComponent(project.value)}`, token: token.value } satisfies QueryRoute
}).pipe(Effect.orElseSucceed(() => inProcess('no-daemon')))

/**
 * Writes where the last one-shot query ran (`<home>/servers/last-query.json`), for `mao doctor`. Best effort: a home that
 * will not take the file costs the doctor line, never the query.
 */
export const recordQueryRoute = Effect.fn('query route record')(
  function* (record: { readonly operation: string; readonly route: QueryRouteReason; readonly at: number }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { home } = yield* installation
    if (home === undefined) return
    const file = path.join(home, ...lastQueryRouteFile)
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* writeAtomic({ file, text: JSON.stringify({ operation: record.operation, route: record.route, at: record.at }) })
  },
  effect => Effect.ignore(effect),
)
