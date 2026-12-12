import { Duration, Effect, FileSystem, Path } from 'effect'
import { acquireLock } from '../fleet-lead/lock.ts'

/**
 * One typecheck per machine. A cold whole-repository tsrs run peaks at 2.3–2.6 GiB (measured 2026-12-06 on the M4),
 * and agents in sibling workspaces starting several at once crashed the owner's Mac; a second run waits for the first
 * instead of starting another checker. The lock lives in a per-user directory, so every workspace of this user shares
 * it, and a holder whose pid is gone is reclaimed (`tooling/fleet-lead/lock.ts`, the fleet's own lock).
 */

const acquire = Effect.fn('typecheck lock acquire')(function* <A, E, R, Alive>(options: {
  readonly directory: string
  readonly pid: number
  readonly token: string
  readonly isAlive: (pid: number) => Effect.Effect<boolean, never, Alive>
  readonly pollEvery: Duration.Input
  readonly onWait: (holder: string) => Effect.Effect<void>
  readonly run: Effect.Effect<A, E, R>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(options.directory, { recursive: true })
  const lock = path.join(options.directory, 'typecheck.lock')
  const attempt = acquireLock({ lock, pid: options.pid, token: options.token, isAlive: options.isAlive }).pipe(
    Effect.catchTags({ LockBusy: () => Effect.succeed(null), LockHolderCorrupt: () => Effect.succeed(null) }),
  )
  let announced = ''
  let held = yield* attempt
  while (held === null) {
    const holder = (yield* fs.readFileString(path.join(lock, 'pid')).pipe(Effect.catch(() => Effect.succeed('')))).trim()
    const [pid = '', ...rest] = holder.split('\n')
    const who = `pid ${pid}${rest.length > 0 ? ` (${rest.join(' ')})` : ''}`
    // An empty holder is a lock between its release and the next claim, or one being recovered: nobody new to name.
    if (pid !== '' && who !== announced) {
      announced = who
      yield* options.onWait(who)
    }
    yield* Effect.sleep(options.pollEvery)
    held = yield* attempt
  }
  const release = held.release
  return yield* options.run.pipe(Effect.ensuring(release.pipe(Effect.ignore)))
})

const flagOff = (value: string | undefined) => {
  const normalized = value?.trim().toLowerCase()
  return normalized === 'off' || normalized === '0' || normalized === 'false'
}

export class MachineLock {
  private constructor() {}

  /** Where the lock lives: `NOTRECODE_TYPECHECK_LOCK_DIR`, else the user's cache directory. */
  static readonly directoryOf = (env: Readonly<Record<string, string | undefined>>): string | undefined => {
    const given = env['NOTRECODE_TYPECHECK_LOCK_DIR']
    if (given !== undefined && given !== '') return given
    const cache = env['XDG_CACHE_HOME']
    if (cache !== undefined && cache !== '') return `${cache}/maocode`
    const home = env['HOME']
    return home === undefined || home === '' ? undefined : `${home}/.cache/maocode`
  }

  /** `NOTRECODE_TYPECHECK_LOCK=off` (or `0`): CI and a machine that can afford parallel checkers skip the wait. */
  static readonly disabled = (env: Readonly<Record<string, string | undefined>>): boolean => flagOff(env['NOTRECODE_TYPECHECK_LOCK'])

  /** Runs `run` while holding the machine-wide typecheck lock, waiting (and saying who holds it) while another run does. */
  static readonly hold = acquire
}
