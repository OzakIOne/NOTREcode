import { contribute, definePlugin, type KernelShape, whenLoaded } from '@maocode/kernel'
import { Host, titleProcess } from '@maocode/host'
import { ConfigStores, LocalSignIn, OwnerTokens, maoCommandFor, ownerAuthorityOf, Runtime, type RuntimeShape, runtimePaths, uiExposure } from '@maocode/runtime'
import { webLogin, webRequestAccess } from '@maocode/web-auth/contracts'
import { Config, Deferred, Effect, Option, Path, PubSub, Ref, Schedule, Schema, Stdio, Stream } from 'effect'
import { cliErrors, type CliFailure } from '../errors.ts'
import { exposedManifest } from '../exposed/manifest.ts'
import { Output, type OutputShape } from '../output.ts'
import { withCliRuntime, type CliRequirements } from '../runtime.ts'
import { served, type ServedAddress } from '../served.ts'
import { serveHandoff } from '../serve-handoff.ts'
import { setupLink } from '../setup-link.ts'
import { CliSettings } from '../settings.ts'
import { whenStopped } from '../stop.ts'

export interface ServeOptions {
  readonly port: number | undefined
  /** `--host`: bind this address instead of `server.host`. */
  readonly host: string | undefined
  /** `setup` (from `mao setup --web`): announce the setup page (`?setup`) instead of the app, and open it from a terminal. */
  readonly page?: 'setup'
  /** `--takeover`: replace the `mao serve` this home runs on its port, interrupting nothing (`../serve-handoff.ts`). */
  readonly takeover?: boolean
  /** `--hot`: a built-in plugin's source saved in this checkout reloads in this server, no restart (`hot-plugins.ts`). */
  readonly hot?: boolean
}

/** What `web.login` answers: the one-use link, its terminal QR code, and what the person must fix before it works. */
type LoginLink = Schema.Schema.Type<typeof webLogin.output>

const ServerDocument = Schema.Struct({
  host: Schema.optionalKey(Schema.String),
  port: Schema.optionalKey(Schema.Int),
  tokens: Schema.optionalKey(Schema.Array(Schema.Unknown)),
})

const PluginsDocument = Schema.Struct({
  builtin: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) }))),
})

const InstallationHints = Schema.Struct({
  server: Schema.optionalKey(ServerDocument),
  participant: Schema.optionalKey(Schema.Unknown),
  plugins: Schema.optionalKey(PluginsDocument),
})

/** The `@ui` exposure the served page needs; this is the plugin's own wording, said here when no link is minted. */
const uiExposureHint = 'the served page needs "@ui" in server.expose: mao config set server.expose \'["@default","@ui"]\''

/**
 * Whether the link this command is about to print reaches the page's operations: `@ui` named in `server.expose`, or the
 * owner credential `mao serve` minted on a loopback or tailnet bind (its sessions carry the owner's groups).
 */
const uiServed = (runtime: RuntimeShape) =>
  runtime.config.server.expose.includes(uiExposure) || ownerAuthorityOf(runtime.config)?.participantId === runtime.config.participant.id

const clockOf = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/** `mao serve :7340` for a bound server: the port is what tells two of them apart in a process list. */
const serveTitle = (url: string) => {
  const port = new URL(url).port
  return port === '' ? 'mao serve' : `mao serve :${port}`
}

/**
 * The one-use login link, minted on demand (`mao web login`). A terminal, and a loopback bind without one (a launcher, an
 * editor task), get the link itself: the owner token was minted here anyway. Any other pipe or log gets the address and
 * the command instead: a code printed into a file is a credential in a file, and the page's own sign-in screen says so.
 */
const minted = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const out = yield* Output
    return yield* kernel.invoke(webLogin, {}).pipe(
      Effect.map(Option.some<LoginLink>),
      // The built-in is off (`plugins.builtin.web-app.enabled: false`) or an older installation lacks it: nothing to announce.
      Effect.catchTag('ResolutionError', error => (error.kind === 'UnknownOperation' ? Effect.succeed(Option.none<LoginLink>()) : Effect.fail(error))),
      Effect.catchTag('WebFailure', failure => Effect.as(out.status(`web UI: no login link: ${failure.message} ${failure.hint}`), Option.none<LoginLink>())),
    )
  })

/** A bind only this machine reaches: printing its one-use link into a redirected stdout does not hand it to anyone else. */
const loopbackUrl = (url: string) => {
  const host = new URL(url).hostname.replace(/^\[|\]$/gu, '')
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1'
}

/**
 * The endpoints it bound, in the shape of whoever reads them: `--json` gets the object its help declares (`{url, wsUrl}`,
 * one line, because a server prints once and a reader following the output takes a record per line), a terminal gets both
 * endpoints named, and any other pipe keeps the bare URLs scripts already parse.
 */
const announceEndpoints = (options: { readonly out: OutputShape; readonly url: string; readonly wsUrl: string }) =>
  Effect.gen(function* () {
    const settings = yield* CliSettings
    if (settings.json) return yield* options.out.line(JSON.stringify({ url: options.url, wsUrl: options.wsUrl }))
    const terminal = yield* (yield* Stdio.Stdio).stdoutIsTerminal
    if (!terminal) {
      yield* options.out.line(options.url)
      return yield* options.out.line(options.wsUrl)
    }
    yield* options.out.line(`http    ${options.url}`)
    yield* options.out.line(`ws      ${options.wsUrl}`)
  })

/** The setup page's link, printed and opened from a terminal, in place of the app's: what `mao setup --web` serves. */
const announceSetup = Effect.fn('serve setup announce')(function* (options: { readonly out: OutputShape; readonly link: string }) {
  const url = setupLink.url(options.link)
  const [first = '', ...rest] = setupLink.lines({ url, opened: yield* setupLink.open(url), serving: true })
  yield* options.out.line(first)
  for (const line of rest) yield* options.out.status(line)
})

/** Prints the way in: a scannable link in a terminal (or a loopback bind), the address and the command everywhere else. */
const announce = (options: {
  readonly kernel: KernelShape
  readonly runtime: RuntimeShape
  readonly url: string
  readonly out: OutputShape
  readonly page: 'app' | 'setup'
}) =>
  Effect.gen(function* () {
    const settings = yield* CliSettings
    // Nobody signs in on this machine: the address is the way in, and there is no link to keep out of a log.
    if (LocalSignIn.off(options.runtime.config))
      return options.page === 'setup'
        ? yield* announceSetup({ out: options.out, link: options.url })
        : yield* options.out.line(`web UI: ${options.url}  (this machine only; sign-in is off)`)
    const servedUi = uiServed(options.runtime)
    const shown = options.page === 'setup' ? setupLink.url(options.url) : options.url
    // A machine stream carries data, not a credential: no link, no QR, and the command that mints one as a diagnostic.
    if (settings.json) {
      yield* options.out.status(`web UI: ${shown} — sign in with: mao web login`)
      if (!servedUi) yield* options.out.status(uiExposureHint)
      return
    }
    const terminal = yield* (yield* Stdio.Stdio).stdoutIsTerminal
    if (!terminal && !loopbackUrl(options.url)) {
      yield* options.out.line(`web UI: ${shown} — sign in with: mao web login`)
      if (!servedUi) yield* options.out.status(uiExposureHint)
      return
    }
    const link = yield* minted(options.kernel)
    if (Option.isNone(link)) {
      if (!servedUi) yield* options.out.status(uiExposureHint)
      if (options.page === 'setup') yield* announceSetup({ out: options.out, link: options.url })
      return
    }
    if (options.page === 'setup') {
      for (const warning of link.value.warnings) yield* options.out.status(warning)
      return yield* announceSetup({ out: options.out, link: link.value.link })
    }
    if (terminal) yield* options.out.line(link.value.qr)
    yield* options.out.line(`web UI: ${link.value.link}  (one use, expires ${clockOf(link.value.expiresAt)})`)
    for (const warning of link.value.warnings) yield* options.out.status(warning)
  })

/**
 * One stdout line per sign-in request: a headless server's owner reads its log (journald, launchd), not an inbox, and the
 * line names the match code and the exact command, with MAOCODE_HOME for a non-default home (the page itself never shows
 * the path). Never the browser's request id, which is that browser's secret.
 */
const accessRequestAnnouncer = (options: { readonly out: OutputShape; readonly maoCommand: string }) =>
  definePlugin({
    id: 'serve-access-announcer',
    version: '0.1.0',
    setup: Effect.succeed([
      whenLoaded(
        contribute(webRequestAccess).observe({
          name: 'announce',
          tap: event =>
            event._tag === 'Succeeded'
              ? options.out.line(
                  `sign-in request from ${event.input.name ?? 'a visitor'} at ${event.input.address ?? 'an unknown address'}, match ${event.output.matchCode} (expires ${clockOf(event.output.expiresAt)}): approve with \`${options.maoCommand} approve ${event.output.matchCode}\``,
                )
              : Effect.void,
        }),
      ),
    ]),
  })

/**
 * The way out of a refused bind, in the order a person runs it: loopback and `mao setup` first (they need no decision),
 * then the explicit credential path for someone who does mean to serve the LAN address — a `secret:` reference, so the
 * token never lands in config — and last the less privileged route, where a fleet worker is enrolled by the coordinator
 * and this machine keeps binding loopback. The README heading holds the same commands with the caveat a hint line is too
 * short for: a bearer token over `http://` on an untrusted network is readable there.
 */
const refusedPublicBind = (host: string) =>
  'Run `mao serve --host 127.0.0.1` to mint an owner token and serve this machine only, or `mao setup` for the guided setup. ' +
  `To bind ${host} on purpose: \`mao secrets set LAN_SERVE_TOKEN\`, then \`mao config set server.tokens\` with one entry naming ` +
  '`secret:LAN_SERVE_TOKEN` (an empty list only), then `mao serve --host <LAN-address>`. ' +
  'Enrolling a fleet worker needs none of that: keep `mao serve --host 127.0.0.1`, point `fleet.listen` at this address, then `mao fleet enroll`. ' +
  'The same steps, and what the token then travels over: apps/cli/README.md#serving-on-a-lan-or-a-tailnet.'

/**
 * Before any runtime boots: `mao serve` on loopback or the tailnet with no `server.tokens` mints the owner token itself
 * (stored as a secret in the home, never printed), so the command works from instinct. A public bind with no tokens still
 * refuses, and names the copyable credential path instead of asking anyone to hand-edit JSON. Returns the address to bind.
 */
export const prepareServe = (options: ServeOptions): Effect.Effect<{ readonly host: string; readonly home: string }, CliFailure, CliRequirements> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const paths = yield* runtimePaths({ project: null })
    const store = yield* ConfigStores.file({ home: paths.home })
    const document = Option.getOrElse(yield* store.read({ scope: 'installation' }), () => ({}))
    const hints: Schema.Schema.Type<typeof InstallationHints> = Option.getOrElse(Schema.decodeUnknownOption(InstallationHints)(document), () => ({}))
    const host = options.host ?? hints.server?.host ?? '127.0.0.1'
    const offRefusal = LocalSignIn.off({ plugins: { builtin: hints.plugins?.builtin ?? {} } }) ? LocalSignIn.remoteBindRefusal(host) : undefined
    if (offRefusal !== undefined) return yield* cliErrors.failure(offRefusal.problem, offRefusal.hint, 'config_invalid')
    if ((hints.server?.tokens ?? []).length > 0) return { host, home: paths.home }
    if (!OwnerTokens.isConnectableHost(host))
      return yield* cliErrors.failure(
        `server.tokens is empty and ${host} is neither loopback nor a tailnet address, so nobody could connect`,
        refusedPublicBind(host),
        'config_invalid',
      )
    const out = yield* Output
    const ensured = yield* OwnerTokens.ensure({ home: paths.home, participant: OwnerTokens.participantOf(document) })
    if (ensured.minted)
      yield* out.status(
        `server: minted ${ensured.token} for ${ensured.participant.id} (stored in ${path.join(paths.home, 'secrets')}, mode 0600; never printed)`,
      )
    return { host, home: paths.home }
  }).pipe(Effect.mapError(cliErrors.renderError))

/**
 * The variable a bundle proof sets on the `mao serve` it launches: the private stdin pipe that launcher keeps is the
 * server's owner, and EOF on it is the end of the server (`apps/web/test/served-app.ts`). Internal and opt-in; no
 * installation, profile or shared server sets it.
 */
const ownerPipeVariable = 'MAOCODE_TEST_OWNER_PIPE'

/** The `MAOCODE_HOME` this process was given explicitly, or none when a command would fall back to `$HOME/.maocode`. */
const explicitHome = Config.option(Config.String('MAOCODE_HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>()))

/**
 * The owner loss a launched scratch server waits for, or `None` for every ordinary `mao serve`.
 *
 * A test that dies must take its server with it. `ignore`d stdin left nothing in the server to notice that, so an
 * orphaned child kept its port and its home's claim until something swept `mao serve :<port>` by title and age — a guess
 * at ownership, and the wrong one when the pid it guesses belongs to someone else. With `MAOCODE_TEST_OWNER_PIPE=1` the
 * launcher hands the server a private stdin pipe and keeps the writer: closing it, or dying, is EOF, and EOF completes
 * this effect. The caller races it against the whole boot-and-serve scope, so the listener closes and the claim is
 * released by the same finalizers a stop signal runs, and no pid is ever signalled from here.
 *
 * Two launchers this mode must refuse before anything is claimed: one whose stdin is a terminal (nothing pipes into it,
 * so the server would outlive everyone) and one that names no `MAOCODE_HOME` (the pipe would own a real installation).
 */
const ownerPipeLoss: Effect.Effect<Option.Option<Effect.Effect<void>>, CliFailure, Stdio.Stdio> = Effect.gen(function* () {
  const enabled = yield* Config.option(Config.String(ownerPipeVariable)).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  if (Option.getOrNull(enabled) !== '1') return Option.none<Effect.Effect<void>>()
  const stdio = yield* Stdio.Stdio
  if (yield* stdio.stdinIsTerminal)
    return yield* cliErrors.failure(
      `${ownerPipeVariable}=1 reads its owner from a stdin pipe, and stdin is a terminal here`,
      `Unset ${ownerPipeVariable} to serve until you stop it, or launch this server from the test that owns it with stdin piped.`,
      'config_invalid',
    )
  if (Option.getOrElse(yield* explicitHome, () => '').trim() === '')
    return yield* cliErrors.failure(
      `${ownerPipeVariable}=1 needs MAOCODE_HOME set to the scratch home it serves`,
      `Set MAOCODE_HOME to the test's own directory, so a pipe that closes can never stop the installation at $HOME/.maocode.`,
      'config_invalid',
    )
  // EOF ends the stream; a read that fails means no more terms can arrive on this pipe, which is the same news.
  return Option.some(
    stdio.stdin.pipe(
      Stream.runDrain,
      Effect.catchCause(() => Effect.void),
    ),
  )
})

/**
 * Prints the address and stays up, hot-reloading plugin files as `plugins.load` says (default `watch`). Always the runtime's server profile: `server.host` / `server.port` from config, or
 * `--port` through the profile's `server` override, so the exposure list and token resolution have one owner.
 *
 * A terminal also gets a one-use login link for the web UI (QR code included): the person serving from their laptop should
 * not have to mint a second one. `mao web login` mints another at any time.
 */
export const runServe = (options: ServeOptions) =>
  Effect.gen(function* () {
    const ownerLoss = yield* ownerPipeLoss
    const serving = Effect.gen(function* () {
      // The token/config check runs before the runtime boots: a public bind with no tokens refuses at once.
      const prepared = yield* prepareServe(options)
      // One server per home: a second one would run its triggers and schedules twice, so it refuses before booting. A
      // takeover claims it from the live holder instead, and binds that server's port once its own kernel is up.
      const maoCommand = yield* maoCommandFor({ home: prepared.home })
      const previous = yield* served.claim({ home: prepared.home, maoCommand, takeover: options.takeover === true })
      const previousRecord = Option.isSome(previous) ? yield* served.recorded(prepared.home) : Option.none<ServedAddress>()
      const port =
        options.port ??
        Option.getOrUndefined(
          Option.map(
            Option.filter(previousRecord, record => Option.contains(previous, record.pid)),
            record => Number(new URL(record.url).port),
          ),
        )
      const announcer = accessRequestAnnouncer({ out: yield* Output, maoCommand })
      const address = yield* Deferred.make<string>()
      const draining = yield* Ref.make(false)
      const servingAgain = yield* PubSub.unbounded<void>()
      const restart = yield* serveHandoff.restartWith({
        home: prepared.home,
        address,
        ownerPipe: Option.isSome(ownerLoss),
        hot: options.hot === true,
        draining,
        servingAgain,
      })
      const handoff = Option.isSome(previous) ? serveHandoff.handoffTo(previous.value) : undefined
      return yield* withCliRuntime(
        ({ kernel }) =>
          Effect.gen(function* () {
            // Each hot reload rewrites the generated-command manifest, so the next `mao --help` shows what changed.
            yield* Effect.forkChild(exposedManifest.follow(kernel))
            // Under --hot the web UI is rebuilt on save, by the server holding the address only: a handed-off one stops its
            // watcher, so two builds never write the served directory at once.
            if (options.hot === true)
              yield* Effect.forkChild(
                Effect.raceFirst(
                  (yield* Effect.promise(() => import('../hot-web.ts'))).watchHotWeb({ kernel, report: line => Effect.logWarning(line) }),
                  Ref.get(draining).pipe(Effect.repeat({ until: handedOff => handedOff, schedule: Schedule.spaced('200 millis') })),
                ),
              )
            const out = yield* Output
            const runtime = yield* Runtime
            const running = Option.getOrNull(runtime.server)
            if (running === null)
              return yield* cliErrors.failure(
                'the server profile did not bind an address',
                'Set server.port with `mao config set server.port <n>`, or pass --port to bind another port.',
              )
            yield* Deferred.succeed(address, running.url)
            // One line per server: a stop signal may end the process without draining the scope (a bundle exited with the
            // record still in place on 2026-12-07), so the signal branch writes it, and the finalizer covers a clean end.
            const announced = yield* Ref.make(false)
            const announceStopped = Effect.gen(function* () {
              const host = yield* Host
              const already = yield* Ref.getAndSet(announced, true)
              if (already) return
              yield* out.status(`stopped ${running.url} (pid ${String(host.pid)})`)
            })
            // A stop signal ends the server at once; a successor's SIGUSR2 ends it once its runs finished (or its cap).
            yield* Effect.forkChild(
              Effect.gen(function* () {
                const host = yield* Host
                yield* Stream.merge(host.onSignal('SIGINT'), host.onSignal('SIGTERM')).pipe(
                  Stream.take(1),
                  Stream.runForEach(() => announceStopped),
                )
              }),
            )
            if (Option.isSome(previous)) {
              yield* out.status(`took ${running.url} over from pid ${String(previous.value)}, which finishes its runs and exits`)
              yield* Effect.forkChild(serveHandoff.recoverWhenGone({ kernel, previous: previous.value }))
              yield* Effect.forkChild(serveHandoff.startBackgroundWhenTrusted({ runtime, previous: previous.value }))
            }
            // Record the address before announcing: `mao web login` in another terminal, a launcher or a test that reacts to
            // the printed URL must find where the page answers.
            yield* served.record({ home: runtime.config.home, url: running.url })
            yield* announceEndpoints({ out, url: running.url, wsUrl: running.wsUrl })
            // The address is known now: `mao serve :7340` is what a system monitor should show, not `mao serve`.
            titleProcess(serveTitle(running.url))
            // A daemon another command started keeps serving this home after this pid dies: name it, and the one command that
            // stops it, so "kill the pid mao serve printed" is not the advice somebody follows into a second runtime.
            for (const other of yield* served.otherServers(runtime.config.home))
              yield* out.status(
                `a shared server (pid ${String(other.pid)}) also serves this home at ${other.url}: it keeps running after this pid stops, and \`mao server stop --yes\` stops it`,
              )
            yield* announce({ kernel, runtime, url: running.url, out, page: options.page ?? 'app' })
            return yield* Effect.raceFirst(
              Effect.scoped(whenStopped),
              Effect.scoped(serveHandoff.whenHandedOff({ kernel, runtime, url: running.url, out, draining })),
            ).pipe(
              Effect.ensuring(
                Effect.gen(function* () {
                  // The log's last line: after a stop signal, a handoff drain or a clean exit, `serve.log` says how this
                  // server ended. A SIGKILL writes nothing, so a missing line is itself the evidence.
                  yield* announceStopped
                  yield* served.forget(runtime.config.home)
                }),
              ),
            )
          }),
        {
          mode: 'server',
          pluginLoad: 'config',
          hot: options.hot === true,
          plugins: [announcer, serveHandoff.drainGate(draining)],
          server: { host: prepared.host, port, handoff, restart, servingAgain: Stream.fromPubSub(servingAgain) },
        },
      )
    }).pipe(Effect.scoped)
    // The race covers the whole scope, readiness included: a launcher that dies while its server still boots leaves no
    // listener, no claim and no record behind, and the losing side is interrupted through those same finalizers.
    return yield* Option.match(ownerLoss, { onNone: () => serving, onSome: loss => Effect.raceFirst(serving, loss) })
  })
