import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { leftoverFailure, leftoversReap, leftoversScan, type Leftover } from '@notrecode/runtime-contracts/leftovers'
import { runsGet } from '@notrecode/runs/contracts'
import { Clock, Effect, FileSystem, Path, Random } from 'effect'
import { ClaudeSessions } from './claude-session.ts'
import { inspectEnded, inspectTurn, overForGood, removeUnchanged, sweepAllowance } from './ended-session.ts'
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
    if (input.project !== null || input.thread != null || !(yield* fs.exists(directory))) return rows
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
            if (time === undefined || time > cutoff) return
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
          const seen = yield* shared ? inspectEnded(file) : inspectTurn(file)
          if (!seen || seen.time > cutoff) return
          const id = 'keeper-spool:' + key + ':' + seen.digest
          if (selected && !selected.has(id)) return
          if (shared) {
            const proof = seen.proof
            if (!gone || !proof || proof.keeperId !== key || !proof.threadId || proof.pid <= 0 || !(yield* gone(proof.pid))) return
            const lock = yield* ClaudeSessions.startLock(proof.threadId)
            yield* lock.take
            if (!(yield* overForGood({ threadId: proof.threadId, kind, keeperId: key }))) return
          } else {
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

    return rows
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
            const removed = new Set((yield* visit(input, selected)).map(row => row.id))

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
