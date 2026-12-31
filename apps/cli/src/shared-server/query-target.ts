import { Host } from '@notrecode/host'
import type { CliServerRoute } from '@notrecode/runtime-contracts/exposure-presentation'
import { installationHomeOf, lastQueryRouteFile, type QueryRouteReason, readFileSettings } from '@notrecode/runtime-contracts/cli-settings'
import { cliErrors, type CliFailure } from '../errors.ts'
import type { LiveServer } from '../served.ts'
import { Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { projectPath } from '../project.ts'
import { reach } from '../reach.ts'
import { buildKey } from './build-id.ts'
import { envKey } from './environment.ts'
import { asksOtherBoot, sharedServerMode } from './setting.ts'
import { decodeServerFile, type ServerFile, slotPaths, writeAtomic } from './slot.ts'

/**
 * Where a one-shot query runs: the address and token of a running shared daemon (its URL already names this command's
 * project), those of this home's `notre serve`, or in-process with the reason, which `notre doctor` reports for the last
 * query.
 */
export type QueryRoute =
  | { readonly _tag: 'Daemon'; readonly url: string; readonly token: string }
  | { readonly _tag: 'Serve'; readonly url: string; readonly token: string }
  | { readonly _tag: 'InProcess'; readonly reason: Exclude<QueryRouteReason, 'daemon' | 'serve' | 'fallback'> }

const inProcess = (reason: Exclude<QueryRouteReason, 'daemon' | 'serve' | 'fallback'>): QueryRoute => ({ _tag: 'InProcess', reason })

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

/** Ends once a busy daemon answers, stopped, or gave its address up. */
const freed = Effect.fn('query daemon freed')(function* (daemon: { readonly server: ServerFile; readonly token: string }): Effect.fn.Return<void> {
  const host = yield* Host
  yield* reach.answered(daemon.server.url)
  if (!(yield* host.isAlive(daemon.server.pid)) || (yield* reach.state(daemon.server.url, daemon.token)) !== 'busy') return
  yield* freed(daemon).pipe(Effect.delay('250 millis'))
})

/**
 * Where a one-shot query runs instead of booting a runtime: `cli.queriesViaDaemon` is on (the default since the owner
 * agreed, 2026-12-06: plans/03-harness.md keeps one-shot mutations in-process), the shared server is not `off`, the
 * invocation asks for the boot the daemon runs (no `--safe`, profile or LKG rollback), and a daemon of this exact build,
 * home and secret set runs and proved that it holds its slot's token. Nothing is started and nothing is written: no key,
 * no slot, no daemon. A busy daemon is waited for and fails with code `timeout` when it stays silent; one that runs and
 * does not prove itself fails with `server_unproven`.
 */
export const queryRoute: Effect.Effect<QueryRoute, CliFailure, FileSystem.FileSystem | Path.Path> = Effect.gen(function* () {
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
  const host = yield* Host
  // A dead daemon's port may belong to another program by now.
  if (!(yield* host.isAlive(server.value.pid))) return inProcess('no-daemon')
  const { url } = server.value
  const daemon = { server: `the shared server (pid ${String(server.value.pid)})`, url, restart: 'notre server restart' }
  const state = yield* reach.state(url, token.value)
  if (state === 'gone') return inProcess('no-daemon')
  if (state === 'unproven') return yield* Effect.fail(reach.unproven(daemon))
  if (state === 'busy') {
    yield* reach.waited({ ...daemon, until: freed({ server: server.value, token: token.value }) })
    // Read again rather than trusted: a restart rewrites the slot.
    return yield* queryRoute
  }

  return { _tag: 'Daemon', url: `${url}?project=${encodeURIComponent(project.value)}`, token: token.value } satisfies QueryRoute
}).pipe(Effect.catch(error => (cliErrors.isCliFailure(error) ? Effect.fail(error) : Effect.succeed(inProcess('no-daemon')))))

/**
 * Whether the server answers this home's own token with everything a read in this process sees: the token is the owner's,
 * for the participant this process runs as. A narrower one would print a shorter list than the command does without a server.
 */
const answersAsHere = Effect.fn('server answers as here')(
  function* (live: LiveServer) {
    const { diskConfig } = yield* Effect.promise(() => import('../disk-config.ts'))
    const { OwnerAuthorities } = yield* Effect.promise(() => import('@notrecode/runtime-contracts/owner-authority'))
    const { config } = yield* diskConfig({ project: yield* projectPath })
    const owner = OwnerAuthorities.of({ server: { ...config.server, host: live.explicitHost ?? config.server.host } })

    return config.server.tokens[0]?.token === OwnerAuthorities.tokenReference && owner?.participantId === config.participant.id
  },
  Effect.orElseSucceed(() => false),
)

/** The reasons that say only that no shared daemon serves this home, which its `notre serve` can still do. */
const withoutDaemon: ReadonlySet<QueryRouteReason> = new Set(['no-daemon', 'shared-server-off'])

/** This home's `notre serve`, when it answers as this process would; `thinServerTarget` sends it nothing secret before its proof. */
const serveRoute = Effect.gen(function* () {
  const { home } = yield* installation
  if (home === undefined) return Option.none<QueryRoute>()
  const { served } = yield* Effect.promise(() => import('../served.ts'))
  // The record alone rules out another build or a recovery boot. Calling that server first cost a read a second whenever it
  // was still starting, for an answer nobody uses.
  const recorded = yield* served.recorded(home)
  if (Option.isNone(recorded) || recorded.value.safe || recorded.value.build !== (yield* buildKey)) return Option.none<QueryRoute>()
  const live = yield* served.liveServer(home)
  // Read again: a restart may have recorded another server meanwhile.
  if (Option.isNone(live) || live.value.safe || live.value.build !== recorded.value.build) return Option.none<QueryRoute>()
  if (!(yield* answersAsHere(live.value))) return Option.none<QueryRoute>()
  const { thinServerTarget } = yield* Effect.promise(() => import('../remote.ts'))

  return Option.map(yield* thinServerTarget({}), ({ url, token }): QueryRoute => ({ _tag: 'Serve', url, token }))
})

/**
 * `queryRoute`, and with no daemon running, this home's `notre serve` for a read that declares it answers the same from any
 * folder (`cli.server.orHere`): `ops run accounts.list` took 6.5 s to boot a runtime for what the server answers in 0.2 s
 * (2026-12-25). The daemon's conditions hold here too: the same build and home, no `--safe` or profile on either side,
 * `cli.queriesViaDaemon` on, and nothing started.
 */
export const readRoute = Effect.fn('read route')(function* (
  declared: CliServerRoute | undefined,
): Effect.fn.Return<QueryRoute, CliFailure, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner> {
  const route = yield* queryRoute
  if (declared?.orHere !== true || route._tag !== 'InProcess' || !withoutDaemon.has(route.reason)) return route

  // A busy server that stays silent fails the read, as every call that belongs to it: a boot beside it would only make it
  // busier. Whatever else keeps it from being asked (it did not prove itself, a file is unreadable) leaves the read here.
  return yield* serveRoute.pipe(
    Effect.map(Option.getOrElse(() => route)),
    Effect.catch(error => (cliErrors.isCliFailure(error) && error.code === 'timeout' ? Effect.fail(error) : Effect.succeed(route))),
  )
})

/**
 * Writes where the last one-shot query ran (`<home>/servers/last-query.json`), for `notre doctor`. Best effort: a home that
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
