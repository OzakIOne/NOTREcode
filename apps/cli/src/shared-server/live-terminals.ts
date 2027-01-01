import { CallerOwner, CurrentInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { installationHomeOf } from '@notrecode/runtime-contracts/cli-settings'
import { SharedServerRefused, serverBind, serverDetach, serverSession } from '@notrecode/runtime-contracts/shared-server'
import { supportedProtocol } from '@notrecode/transport'
import { Duration, Effect, FileSystem, Option, Path, Ref, type Scope, Stream } from 'effect'
import type { ServedTerminals } from '../served.ts'
import { sessionGraceMs, terminalSessionContributions } from './session-contributions.ts'
import { makeSessionRegistry } from './sessions.ts'
import { homeKey } from './slot.ts'
import { terminalKey } from './terminal-key.ts'

/**
 * Terminals on the live `notre serve` (plans/work/terminal-joins-live-server.md, step 1): the server records which project,
 * `NOTRECODE_*` values and protocol it runs, and serves terminal sessions of that project with their own shell variables.
 * Off until `cli.terminalsJoinServer`; no terminal joins by itself yet.
 *
 * It is stricter than the daemon, because other people and devices reach this server too: only the owner's own credential
 * opens a session, for this project and these values, and a terminal's variables go only to turns the owner started.
 */
export const makeLiveTerminals = Effect.fn('live terminals make')(function* (options: {
  readonly home: string
  readonly project: string
  /** The environment this server runs with, and the profile it booted (`--profile` is in no variable). */
  readonly env: Readonly<Record<string, string | undefined>>
  readonly profile: string | undefined
  /** Set while this server hands its address to a successor. */
  readonly draining: Ref.Ref<boolean>
  /** The server's life: the wait after a closed terminal ends with it. */
  readonly scope: Scope.Scope
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const canonical = (folder: string) => fs.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder)))
  const key = yield* homeKey(options.home)
  const project = yield* canonical(options.project)
  const mine = yield* terminalKey({ key, env: options.env, home: yield* canonical(options.home), profile: options.profile })
  const sessions = yield* makeSessionRegistry

  const admit = (session?: typeof serverSession.input.Type) =>
    Effect.gen(function* () {
      if (!(yield* CallerOwner))
        return yield* new SharedServerRefused({
          message: "only the owner's own terminal opens a session on this server",
          hint: 'Run `notre` on the machine that serves, as the person who started the server.',
        })
      if (session === undefined) return {}
      if (yield* Ref.get(options.draining))
        return yield* new SharedServerRefused({
          message: 'this server is handing over to the next one and takes no new terminal',
          hint: 'Run the command again: the next server answers at the same address.',
        })
      if ((yield* canonical(session.project)) !== project)
        return yield* new SharedServerRefused({
          message: `this server runs ${project}, not ${session.project}`,
          hint: `Run \`notre\` from ${project}, or let the terminal use its own background server.`,
        })
      const home = installationHomeOf({ env: session.env, path })
      const theirs = yield* terminalKey({
        key,
        env: session.env,
        home: home === undefined ? '' : yield* canonical(home),
        profile: session.env['NOTRECODE_PROFILE'],
        // A hash that fails here is a broken server, not a refusal the terminal can act on.
      }).pipe(Effect.orDie)
      if (theirs !== mine)
        return yield* new SharedServerRefused({
          message: "this terminal's NOTRECODE_* variables differ from the ones this server started with",
          hint: 'Run `notre serve --restart` from this terminal to serve with its variables, or let the terminal use its own background server.',
        })

      return { owner: (yield* CurrentInvocation).participant.id }
    })

  const plugin = definePlugin({
    id: 'live-terminals',
    version: '0.1.0',
    operations: [serverSession, serverBind, serverDetach],
    setup: Effect.succeed([
      ...terminalSessionContributions({
        sessions,
        admit,
        // An open terminal is not told of a handover yet: following the server through a restart is the plan's fourth step.
        draining: Stream.never,
        keepsRuns: Ref.get(options.draining),
        afterGrace: end => Effect.asVoid(Effect.forkIn(Effect.delay(end, Duration.millis(sessionGraceMs(options.env))), options.scope)),
      }),
    ]),
  })
  return {
    plugin,
    /** What `served.json` says, so a terminal can tell whether this server is one it may join. */
    record: { project, envKey: mine, protocol: supportedProtocol } satisfies ServedTerminals,
    // A thread no terminal holds keeps this server's own environment, never the first terminal's.
    environment: { envFor: sessions.envFor, projectEnv: () => Option.none<Readonly<Record<string, string>>>() },
  }
})
