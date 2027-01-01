import { Clock, Duration, Effect, type FileSystem, type Path } from 'effect'
import { LedgerFormat } from './landing-ledger.ts'

/** As long as a lander keeps the logs of a refusal (`keep_gate_logs` in land-git.sh). */
const kept = Duration.days(7)

/** A gate's own folder, `<YYYYMMDD-HHMMSS>-<branch>`. Nothing with another name is ever deleted. */
const gateFolder = /^(\d{8}-\d{6})-./u

/**
 * Deletes the gate logs older than a week from this machine's copy. A lander deletes its own, but the copy is filled by
 * an rsync that only adds. The age is read from the folder's name: a copied folder's file time can be that of the copy.
 */
export const dropOldGateLogs = Effect.fn('landing gate logs drop')(function* (input: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly folder: string
}) {
  const { fs, path, folder } = input
  const now = yield* Clock.currentTimeMillis
  const oldest = LedgerFormat.time(now - Duration.toMillis(kept))
    .replaceAll(/[-:]/gu, '')
    .replace(' ', '-')
  const names = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  const old = names.filter(name => {
    const at = gateFolder.exec(name)?.[1]

    return at !== undefined && at < oldest
  })
  yield* Effect.forEach(old, name => fs.remove(path.join(folder, name), { recursive: true }).pipe(Effect.ignore), { discard: true, concurrency: 4 })
})
