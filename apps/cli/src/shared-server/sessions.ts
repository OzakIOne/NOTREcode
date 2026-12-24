import type { Participant } from '@notrecode/kernel/invocation'
import { Clock, Effect, HashMap, Option, Ref } from 'effect'
import { daemonEnvironment } from './environment.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/** What a terminal reported about itself when it opened a session: shown by `server.info`, never used to authenticate. */
interface SessionClient {
  readonly pid: number
  readonly build: string
}

/** One attached terminal. Its environment lives in memory only: never in SQLite, never in a log (plan §2.6). */
interface Session {
  readonly sessionId: string
  readonly cwd: string
  /** The project this session attached for, canonical (the router resolved it before any runtime booted). */
  readonly project: string
  /** The terminal's whole environment, allowlist applied there: what a thread bound to it gets for its tools. */
  readonly env: Readonly<Record<string, string>>
  readonly client: SessionClient
  /**
   * The participant who opened it, on a server other people reach too: only turns that person started get `env`. Absent
   * on the daemon, which nobody but this machine's owner reaches.
   */
  readonly owner?: string
  readonly openedAt: number
}

interface LiveSession {
  readonly session: Session
  readonly startedRuns: ReadonlyArray<string>
  /** The terminal called `server.detach`: its runs outlive it, so closing the session interrupts nothing. */
  readonly detached: boolean
}

interface SessionState {
  readonly sessions: HashMap.HashMap<string, LiveSession>
  /** thread → session id: the environment a thread's tools run in (`shell.environment`, chunk C). */
  readonly bindings: HashMap.HashMap<string, string>
  /**
   * project → the allowlist subset of the first session seen for it. Tools of an unbound thread fall back to it, so a
   * terminal's full environment never reaches a tool (Codex #53547, #60332).
   */
  readonly projectEnvs: HashMap.HashMap<string, Readonly<Record<string, string>>>
}

/**
 * What the `shell.environment` implementation reads: a thread's bound terminal environment, or the allowlist-only
 * environment of the session that booted a project. The tag is `@notrecode/runtime-contracts`' because the implementation
 * is a plugin's: the daemon provides it here, from `SessionRegistry`.
 */
export { SharedServerEnvironment } from '@notrecode/runtime-contracts/shared-server'

export interface SessionRegistryShape {
  /** Records a terminal and returns its session id; the first session for a project fixes that project's tools fallback. */
  readonly open: (options: {
    readonly cwd: string
    readonly project: string
    readonly env: Readonly<Record<string, string>>
    readonly client: SessionClient
    readonly owner?: string
  }) => Effect.Effect<Session>
  /**
   * Forgets a session and returns the runs it started that must be interrupted: none when it called `server.detach`, so
   * a detached turn keeps running (user decision, plan §2.6).
   */
  readonly close: (sessionId: string) => Effect.Effect<ReadonlyArray<string>>
  /** Binds a thread to the session's environment, and records the run the session starts on it. */
  readonly bind: (options: { readonly sessionId: string; readonly thread: string; readonly runId?: string | undefined }) => Effect.Effect<void>
  readonly detach: (sessionId: string) => Effect.Effect<void>
  /** Synchronous on purpose: an operation implementation reads it at call time, without forking. */
  readonly envFor: (thread: string | undefined, caller?: Participant) => Option.Option<Readonly<Record<string, string>>>
  readonly projectEnv: (project: string | undefined) => Option.Option<Readonly<Record<string, string>>>
  /** Open sessions, all of them or those of one project. */
  readonly count: (project?: string) => number
  readonly get: (sessionId: string) => Option.Option<Session>
  /** The runs a session started and has not detached from: what its end interrupts. */
  readonly startedRuns: (sessionId: string) => ReadonlyArray<string>
}

/** Whether `caller` is `owner`, or acts for them at the end of its `onBehalfOf` chain, with no other installation on the way. */
const actsFor = (owner: string, caller: Participant | undefined): boolean => {
  if (caller === undefined || caller.installation !== undefined) return false
  return caller.onBehalfOf === undefined ? caller.id === owner : actsFor(owner, caller.onBehalfOf)
}

const empty = (): SessionState => ({ sessions: HashMap.empty(), bindings: HashMap.empty(), projectEnvs: HashMap.empty() })

/**
 * The daemon's sessions: who is attached, what environment each thread runs tools in, and which runs each session
 * started. Effect-backed but read synchronously, because `shell.environment` answers inside another operation's run.
 */
export const makeSessionRegistry = Effect.gen(function* () {
  const state = yield* Ref.make<SessionState>(empty())

  const open: SessionRegistryShape['open'] = options =>
    Effect.gen(function* () {
      const openedAt = yield* Clock.currentTimeMillis
      const session: Session = { sessionId: WallClock.randomId(), ...options, openedAt }
      yield* Ref.update(state, current => {
        const firstForProject = HashMap.every(current.sessions, live => live.session.project !== options.project)
        return {
          sessions: HashMap.set(current.sessions, session.sessionId, { session, startedRuns: [], detached: false }),
          bindings: current.bindings,
          projectEnvs: firstForProject ? HashMap.set(current.projectEnvs, options.project, daemonEnvironment(options.env)) : current.projectEnvs,
        }
      })

      return session
    })
  const close: SessionRegistryShape['close'] = sessionId =>
    Ref.modify(state, (current): readonly [ReadonlyArray<string>, SessionState] => {
      const live = HashMap.get(current.sessions, sessionId)
      if (Option.isNone(live)) return [[], current]
      const sessions = HashMap.remove(current.sessions, sessionId)
      const runIds = live.value.detached ? [] : live.value.startedRuns
      // A session's bindings end with it; a thread it bound falls back to the project's allowlist environment.
      const bindings = HashMap.reduce(current.bindings, HashMap.empty<string, string>(), (kept, sessionForThread, thread) =>
        sessionForThread === sessionId ? kept : HashMap.set(kept, thread, sessionForThread),
      )
      return [runIds, { ...current, sessions, bindings }]
    })
  const bind: SessionRegistryShape['bind'] = options =>
    Ref.update(state, current => {
      const live = HashMap.get(current.sessions, options.sessionId)
      if (Option.isNone(live)) return current
      const sessions =
        options.runId === undefined || live.value.startedRuns.includes(options.runId)
          ? current.sessions
          : HashMap.set(current.sessions, options.sessionId, { ...live.value, startedRuns: [...live.value.startedRuns, options.runId] })
      return { ...current, sessions, bindings: HashMap.set(current.bindings, options.thread, options.sessionId) }
    })
  const detach: SessionRegistryShape['detach'] = sessionId =>
    Ref.update(state, current =>
      Option.match(HashMap.get(current.sessions, sessionId), {
        onNone: () => current,
        onSome: live => ({ ...current, sessions: HashMap.set(current.sessions, sessionId, { ...live, detached: true }) }),
      }),
    )
  const envFor: SessionRegistryShape['envFor'] = (thread, caller) => {
    if (thread === undefined) return Option.none()
    const current = Ref.getUnsafe(state)
    return HashMap.get(current.bindings, thread).pipe(
      Option.flatMap(sessionId => HashMap.get(current.sessions, sessionId)),
      Option.filter(({ session }) => session.owner === undefined || actsFor(session.owner, caller)),
      Option.map(live => live.session.env),
    )
  }
  const projectEnv: SessionRegistryShape['projectEnv'] = project =>
    project === undefined ? Option.none() : HashMap.get(Ref.getUnsafe(state).projectEnvs, project)
  const count: SessionRegistryShape['count'] = project => {
    const sessions = Ref.getUnsafe(state).sessions
    return project === undefined ? HashMap.size(sessions) : HashMap.reduce(sessions, 0, (total, live) => (live.session.project === project ? total + 1 : total))
  }
  const get: SessionRegistryShape['get'] = sessionId => Option.map(HashMap.get(Ref.getUnsafe(state).sessions, sessionId), live => live.session)
  const startedRuns: SessionRegistryShape['startedRuns'] = sessionId =>
    Option.getOrElse(
      Option.map(HashMap.get(Ref.getUnsafe(state).sessions, sessionId), live => live.startedRuns),
      () => [],
    )
  return { open, close, bind, detach, envFor, projectEnv, count, get, startedRuns } satisfies SessionRegistryShape
})
