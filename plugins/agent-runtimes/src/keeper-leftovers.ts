import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { leftoverFailure, leftoversReap, leftoversScan, NotDueReports, type Leftover } from '@notrecode/runtime-contracts/leftovers'
import { runsGet } from '@notrecode/runs/contracts'
import { Clock, Effect, FileSystem, Path, Random } from 'effect'
import { inspectTurn, removableSessionSpool, removeUnchanged, sweepAllowance } from './ended-session.ts'
import { KeeperClient } from './keeper/client.ts'

interface Source {
  readonly home: string
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly gone: ((pid: number) => Effect.Effect<boolean>) | undefined
  readonly kind: string
}

// One registration for the shared directory. A receipt names the bytes inspected, never just a reusable filename.
export const keeperLeftovers = ({ home, fs, path, gone, kind }: Source) => {
  const directory = path.dirname(KeeperClient.recordOf({ home, path, runId: 'any' }))
  const visit = Effect.fn('keeper leftovers inspect')(function* (input: typeof leftoversScan.input.Type, selected?: ReadonlySet<string>) {
    const rows: Leftover[] = []
    // The files the grace period still keeps, each with the moment it becomes due.
    const waiting: Array<number> = []
    const nothing = { items: rows, notDue: NotDueReports.none }
    if (input.project !== null || input.thread != null || !(yield* fs.exists(directory))) return nothing
    const kernel = yield* Kernel
    const cutoff = (yield* Clock.currentTimeMillis) - input.olderThanDays * 86400000
    const names = yield* fs.readDirectory(directory)
    const diagnostic = input.kind === 'keeper-log'
    const suffix = diagnostic ? '.end.jsonl' : '.spool.jsonl'
    const files = names.filter(name => name.endsWith(suffix) && /^[\w-]+$/u.test(name.slice(0, -suffix.length)))
    const start = yield* Random.nextIntBetween(0, Math.max(1, files.length))
    const keys = new Set(Array.from(selected ?? [], id => id.split(':')[1]))
    const candidates = selected ? files.filter(name => keys.has(name.slice(0, -suffix.length))) : [...files.slice(start), ...files.slice(0, start)].slice(0, 12)
    let spent = 0
    yield* Effect.forEach(
      candidates,
      name =>
        Effect.gen(function* () {
          const key = name.slice(0, -suffix.length)
          const file = path.join(directory, name)
          const busy = (other: string) => other.startsWith(key + '.') && other !== name && other !== key + '.end.jsonl'
          if (!diagnostic && names.some(busy)) return
          const stat = yield* fs.lstat(file)
          const size = Number(stat.size)
          const allowance = sweepAllowance(spent, size)
          if (stat.type !== 'File' || (!selected && !allowance)) return
          spent += allowance
          if (diagnostic) {
            const time = stat.mtime._tag === 'Some' ? stat.mtime.value.getTime() : undefined
            if (time === undefined) return
            if (time > cutoff) {
              waiting.push(time + input.olderThanDays * 86400000)
              return
            }
            const id = 'keeper-log:' + key + ':' + time + ':' + size
            if (selected) {
              if (!selected.has(id)) return
              yield* fs.remove(file)
            }
            rows.push({
              id,
              kind: 'keeper-log',
              title: key,
              detail: 'Keeper exit diagnostic.',
              since: time,
              removable: true,
              blocker: null,
              owner: null,
              ownerGone: false,
              sizeBytes: size,
            })
            return
          }
          const shared = key.startsWith('session-')
          const seen = yield* shared ? removableSessionSpool({ file, keeperId: key, kind, gone }) : inspectTurn(file)
          if (!seen) return
          if (seen.time > cutoff) {
            waiting.push(seen.time + input.olderThanDays * 86400000)
            return
          }
          const id = 'keeper-spool:' + key + ':' + seen.digest
          if (selected && !selected.has(id)) return
          if (!shared) {
            const run = yield* kernel.invoke(runsGet, { runId: key })
            if (run.state !== 'completed' || !run.kind.startsWith('agent.external.')) return
          }
          if (selected && ((yield* fs.readDirectory(directory)).some(busy) || !(yield* removeUnchanged(file, seen)))) return
          rows.push({
            id,
            kind: 'keeper-spool',
            title: key,
            detail: 'Closed keeper output, acknowledged through the final line.',
            since: seen.time,
            removable: true,
            blocker: null,
            owner: null,
            ownerGone: false,
            sizeBytes: seen.size,
          })
        }).pipe(Effect.scoped, Effect.provideService(FileSystem.FileSystem, fs), Effect.ignoreCause),
      { discard: true },
    )

    return { items: rows, notDue: NotDueReports.at(waiting) }
  })
  const match = { keys: ['keeper-spool', 'keeper-log'] }
  return [
    whenLoaded(contribute(leftoversScan).impl({ name: 'keeper-spool', match, run: input => visit(input).pipe(Effect.mapError(leftoverFailure)) })),
    whenLoaded(
      contribute(leftoversReap).impl({
        name: 'keeper-spool',
        match,
        run: input =>
          Effect.gen(function* () {
            const selected = new Set(input.ids)
            const removed = new Set((yield* visit(input, selected)).items.map(row => row.id))

            return input.ids.map(id => ({
              id,
              removed: removed.has(id),
              message: removed.has(id) ? 'Removed.' : 'Spool unavailable or changed. Refresh Leftovers.',
            }))
          }).pipe(Effect.mapError(leftoverFailure)),
      }),
    ),
  ]
}
