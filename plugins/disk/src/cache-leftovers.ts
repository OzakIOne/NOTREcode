import { Host } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { ContentHash } from '@notrecode/kernel/hash'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { leftoversScan, leftoversReap, leftoverFailure, NotDueReports, type Leftover } from '@notrecode/leftovers/contracts'
import { Clock, Effect, FileSystem, Option, Path, Schema } from 'effect'

const manifest = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ format: Schema.Literal(12), project: Schema.String })))
type Criteria = typeof leftoversScan.input.Type
type Limits = { readonly compileCacheBytes?: number; readonly commandCacheBytes?: number; readonly cacheDays?: number }

export const cacheLeftovers = (home: string, fs: FileSystem.FileSystem, path: Path.Path, limits: Limits) => {
  const root = path.join(home, 'cache')
  const directory = (kind: string) => path.join(root, kind)
  const inspect = Effect.fn('disk cache inspect')(function* (input: Criteria, name: string) {
    const file = path.join(directory(input.kind), name)
    const stat = yield* fs.lstat(file)
    if (Option.isNone(stat.mtime) || Option.isNone(stat.ino)) return
    let time = stat.mtime.value.getTime()
    let bytes = 0
    let idle = false
    if (input.kind === 'cli-commands') {
      if (stat.type !== 'File' || !/^[a-f0-9]{8}\.json$/u.test(name)) return
      bytes = Number(stat.size)
      const found = manifest(yield* fs.readFileString(file))
      if (Option.isSome(found)) {
        const project = found.value.project
        if (path.isAbsolute(project) && path.normalize(project) === project && name === ContentHash.short(project) + '.json') {
          const parent = yield* fs.stat(path.dirname(project))
          if (parent.type === 'Directory')
            idle = yield* fs.lstat(project).pipe(Effect.match({ onSuccess: () => false, onFailure: error => error.reason._tag === 'NotFound' }))
        }
      }
    } else {
      if (stat.type !== 'Directory' || !/^[a-z0-9]{1,13}-[0-9a-f]{8}$/u.test(name)) return
      const host = yield* Host
      const gone = host.isGone
      const names = yield* fs.readDirectory(file)
      const readers = names.filter(entry => /^\.reader-[1-9]\d*$/u.test(entry))
      idle = !!gone && readers.length > 0
      yield* Effect.forEach(
        names,
        entry =>
          Effect.gen(function* () {
            const child = path.join(file, entry)
            const info = yield* fs.lstat(child)
            if (readers.includes(entry)) {
              const pid = Number(entry.slice(8))
              if (!gone || !Number.isSafeInteger(pid) || info.type !== 'File' || !(yield* gone(pid))) idle = false
              return
            }
            if (info.type !== 'Directory' || !/^v\d+\.\d+\.\d+-[\w.-]+$/u.test(entry)) {
              idle = false
              return
            }
            yield* Effect.forEach(
              yield* fs.readDirectory(child),
              part =>
                Effect.gen(function* () {
                  const item = yield* fs.lstat(path.join(child, part))
                  if (item.type !== 'File' || Option.isNone(item.mtime) || !/^[a-f0-9]+$/u.test(part)) {
                    idle = false
                    return
                  }
                  bytes += Number(item.size)
                  time = Math.max(time, item.mtime.value.getTime())
                }),
              { discard: true },
            )
          }),
        { discard: true },
      )
    }
    const id = [input.kind + ':' + name, stat.ino.value, time, bytes].join(':')

    return { id, name, file, time, bytes, idle }
  })
  const scan = Effect.fn('disk cache scan')(function* (input: Criteria) {
    const rows: Leftover[] = []
    // The entries the grace period still keeps, with the date each becomes due.
    const waiting: Array<number> = []
    if (input.thread != null || input.project !== null) return { items: rows, notDue: NotDueReports.at(waiting) }
    const dir = directory(input.kind)
    if (!(yield* fs.exists(dir)) || (yield* fs.lstat(root)).type !== 'Directory' || (yield* fs.lstat(dir)).type !== 'Directory')
      return { items: rows, notDue: NotDueReports.at(waiting) }
    const all = yield* Effect.forEach(yield* fs.readDirectory(dir), name => inspect(input, name).pipe(Effect.orElseSucceed(() => undefined)))
    const files = all.filter(item => item !== undefined).sort((a, b) => a.time - b.time || a.name.localeCompare(b.name))
    const now = yield* Clock.currentTimeMillis
    const limit = input.kind === 'node-compile' ? limits.compileCacheBytes : limits.commandCacheBytes
    let total = files.reduce((sum, item) => sum + item.bytes, 0)
    for (const item of files) {
      const days = (now - item.time) / 86400000
      if (item.idle && days < input.olderThanDays) waiting.push(item.time + input.olderThanDays * 86400000)
      if (!item.idle || days < input.olderThanDays || (days < (limits.cacheDays ?? input.olderThanDays) && total <= (limit ?? Infinity))) continue
      rows.push({
        id: item.id,
        kind: input.kind,
        title: item.name,
        path: item.file,
        detail: input.kind === 'node-compile' ? 'Unused build cache. Node rebuilds it on demand.' : 'Command cache for a project that no longer exists.',
        since: item.time,
        removable: true,
        blocker: null,
        owner: null,
        ownerGone: false,
        sizeBytes: item.bytes,
      })
      total -= item.bytes
    }

    return { items: rows, notDue: NotDueReports.at(waiting) }
  })
  const match = { keys: ['node-compile', 'cli-commands'] }
  return [
    whenLoaded(contribute(leftoversScan).impl({ name: 'disk-caches', match, run: input => scan(input).pipe(Effect.mapError(leftoverFailure)) })),
    whenLoaded(
      contribute(leftoversReap).impl({
        name: 'disk-caches',
        match,
        run: input =>
          Effect.gen(function* () {
            const fresh = new Map((yield* scan(input)).items.map(item => [item.id, item]))
            return yield* Effect.forEach(input.ids, id =>
              Effect.gen(function* () {
                const file = fresh.get(id)?.path
                const removed = file
                  ? yield* Effect.acquireUseRelease(
                      fs.makeDirectory(file + '.lock'),
                      () =>
                        Effect.gen(function* () {
                          const current = yield* inspect(input, path.basename(file))
                          if (!current?.idle || current.id !== id) return false
                          yield* fs.remove(file, { recursive: input.kind === 'node-compile' })

                          return true
                        }),
                      () => fs.remove(file + '.lock').pipe(Effect.ignore),
                    ).pipe(Effect.orElseSucceed(() => false))
                  : false

                return { id, removed, message: removed ? 'Removed.' : 'Cache active, changed or unavailable. Refresh Leftovers.' }
              }),
            )
          }).pipe(Effect.mapError(leftoverFailure)),
      }),
    ),
  ]
}
