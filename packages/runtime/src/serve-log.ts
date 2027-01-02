import { contribute } from '@notrecode/kernel/contribution'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { leftoverFailure, leftoversScan, leftoversReap, NotDueReports, type Leftover } from '@notrecode/runtime-contracts/leftovers'
import { Clock, Effect, FileSystem, Option, Path } from 'effect'

const identity = (stat: FileSystem.File.Info) =>
  stat.type === 'File' && Option.isSome(stat.ino) && Option.isSome(stat.birthtime) && Option.exists(stat.nlink, n => n === 1n)
    ? { key: [stat.dev, stat.ino.value, stat.birthtime.value.getTime()].join('-'), time: stat.birthtime.value.getTime() }
    : undefined

// A request only follows this inode. The writer consumes it before measuring the next restart offset.
// Old writers keep their open descriptor, so even output during a handover reaches the archived file.
export const rotateRequestedLog = Effect.fn('serve log rotate')(
  function* (log: string, fs: FileSystem.FileSystem) {
    const request = log + '.rotate'
    if (!(yield* fs.exists(request))) return
    yield* Effect.acquireUseRelease(
      fs.makeDirectory(request + '.lock'),
      () =>
        Effect.gen(function* () {
          if ((yield* fs.lstat(request)).type !== 'File') return
          const key = yield* fs.readFileString(request)
          const current = identity(yield* fs.lstat(log))
          if (current && current.key === key) {
            yield* fs.rename(log, log + '.' + globalThis.crypto.randomUUID())
          }
          yield* fs.remove(request)
        }),
      () => fs.remove(request + '.lock').pipe(Effect.ignore),
    )
  },
  rotate => Effect.ignore(rotate),
)

export const serveLogLeftovers = (home: string, fs: FileSystem.FileSystem, path: Path.Path) => {
  const directory = path.join(home, 'logs')
  const log = path.join(directory, 'serve.log')
  const request = log + '.rotate'
  const scan = Effect.fn('serve log preview')(function* (input: typeof leftoversScan.input.Type) {
    const rows: Leftover[] = []
    const nothing = { items: rows, notDue: NotDueReports.at([]) }
    if (input.project !== null || input.thread != null || !path.isAbsolute(home) || !(yield* fs.exists(log)) || (yield* fs.exists(request))) return nothing
    if ((yield* fs.lstat(directory)).type !== 'Directory') return nothing
    const stat = yield* fs.lstat(log)
    const current = identity(stat)
    if (!current || !stat.size || current.time <= 0) return nothing
    // A log nothing has written to for less than the grace period waits for it: the server may write again any minute.
    const dueAt = current.time + input.olderThanDays * 86400000
    if (dueAt > (yield* Clock.currentTimeMillis)) return { items: rows, notDue: NotDueReports.at([dueAt]) }
    rows.push({
      id: 'serve-log:' + current.key,
      kind: 'serve-log',
      title: 'Rotate serve.log at the next server start',
      detail: 'Keep all existing output beside the new log. No bytes are deleted.',
      since: current.time,
      owner: null,
      ownerGone: false,
      removable: true,
      blocker: null,
      sizeBytes: 0,
    })

    return { items: rows, notDue: NotDueReports.at([]) }
  })
  const match = { keys: ['serve-log'] }
  return [
    whenLoaded(contribute(leftoversScan).impl({ name: 'serve-log', match, run: input => scan(input).pipe(Effect.mapError(leftoverFailure)) })),
    whenLoaded(
      contribute(leftoversReap).impl({
        name: 'serve-log',
        match,
        run: input =>
          Effect.forEach(input.ids, id =>
            Effect.gen(function* () {
              const fresh = (yield* scan(input)).items
              if (!fresh.some(row => row.id === id)) return { id, removed: false, message: 'Log changed or rotation already requested. Refresh Leftovers.' }
              yield* fs.writeFileString(request, id.slice('serve-log:'.length), { flag: 'wx', mode: 0o600 })

              return { id, removed: true, message: 'Rotation requested for the next server start.' }
            }),
          ).pipe(Effect.mapError(leftoverFailure)),
      }),
    ),
  ]
}
