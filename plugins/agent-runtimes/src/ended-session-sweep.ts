import { Effect, FileSystem, Option, Path } from 'effect'
import { removableSessionSpool, removeUnchanged } from './ended-session.ts'
import { KeeperClient } from './keeper/client.ts'
import { WarmSpool } from './warm-unposted.ts'

/** Every warm session's output file in the keepers' folder, with the keeper each belongs to. */
const sessionSpools = Effect.fnUntraced(function* (input: { readonly home: string; readonly fs: FileSystem.FileSystem; readonly path: Path.Path }) {
  const directory = input.path.dirname(KeeperClient.recordOf({ home: input.home, path: input.path, runId: 'any' }))
  const names = yield* input.fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

  return names.flatMap(name => {
    const keeperId = Option.getOrUndefined(WarmSpool.keeperIdOfSpool(name))

    return keeperId === undefined ? [] : [{ keeperId, file: input.path.join(directory, name) }]
  })
})

/** What the keepers' folder holds of warm sessions' output: the folder's own names and sizes, never a file's contents. */
interface EndedSessionSpoolsOnDisk {
  /** Every `session-….spool.jsonl` file of the keepers' folder. */
  files: number
  bytes: number
}

/**
 * What a start can say of the warm sessions' output files before it serves anything: how many there are and what they
 * take, read from the folder and each file's size alone. A start opens no spool, so it pays one `stat` per file and no
 * more; the sweep below reads them, once the kernel is ready.
 */
export const countEndedSessionSpools = Effect.fn('ended session spools count')(function* (input: {
  readonly home: string
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
}) {
  const counted: EndedSessionSpoolsOnDisk = { files: 0, bytes: 0 }
  for (const spool of yield* sessionSpools(input)) {
    const stat = yield* input.fs.stat(spool.file).pipe(Effect.option)
    if (Option.isNone(stat) || stat.value.type !== 'File') continue
    counted.files += 1
    counted.bytes += Number(stat.value.size)
  }

  return counted
})

/**
 * What one sweep of the warm sessions' output files saw: how many of them the keepers' folder holds, what they take, which
 * ones nothing can need any more, and what the kept ones still hold. A file goes only once its session is over for good
 * (`removableSessionSpool`): its stream closed on a settled receipt with every line stored, its keeper gone, and every turn
 * of its thread settled. A removal is the setting's to ask for; without it a sweep only counts.
 */
interface EndedSessionSpoolSweep extends EndedSessionSpoolsOnDisk {
  /** The files nothing can need any more, and the bytes they take; with the removal on they are gone afterwards. */
  removable: number
  removableBytes: number
  /** The files that stay, and the answers they hold past the last line a server stored: no turn posted those yet. */
  kept: number
  unposted: number
  /** The files this sweep removed: always 0 while the removal setting is off. */
  removed: number
}

/**
 * The full pass over those files, for the ones nothing can need any more: it reads each one (a start does not, it waits for
 * the kernel to be ready first) and removes what the setting allows. A file is removed only while it is still the exact
 * bytes inspected.
 */
export const sweepEndedSessionSpools = Effect.fn('ended session spools sweep')(function* (input: {
  readonly home: string
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly kind: string
  readonly gone: ((pid: number) => Effect.Effect<boolean>) | undefined
  /** Whether the files nothing needs may go, as `claudeRemoveEndedSessionSpools` says; false only counts them. */
  readonly remove: boolean
}) {
  const swept: EndedSessionSpoolSweep = { files: 0, bytes: 0, removable: 0, removableBytes: 0, kept: 0, unposted: 0, removed: 0 }
  for (const spool of yield* sessionSpools(input)) {
    yield* Effect.gen(function* () {
      const stat = yield* input.fs.stat(spool.file)
      if (stat.type !== 'File') return
      const size = Number(stat.size)
      swept.files += 1
      swept.bytes += size
      const seen = yield* removableSessionSpool({ ...spool, kind: input.kind, gone: input.gone })
      if (seen !== undefined) {
        swept.removable += 1
        swept.removableBytes += size
        if (input.remove && (yield* removeUnchanged(spool.file, seen))) swept.removed += 1

        return
      }
      // Kept: how many answers it holds that no turn stored, so the preview says what still matters in it.
      const held = yield* KeeperClient.readSpoolFile(spool.file)
      swept.kept += 1
      swept.unposted += Option.match(held, { onNone: () => 0, onSome: each => WarmSpool.unpostedOf(each).length })
    }).pipe(Effect.scoped, Effect.provideService(FileSystem.FileSystem, input.fs), Effect.provideService(Path.Path, input.path), Effect.ignoreCause)
  }

  return swept
})
