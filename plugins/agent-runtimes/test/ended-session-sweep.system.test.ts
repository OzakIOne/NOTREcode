import { assert, describe } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsRecover } from '@notrecode/runs'
import { Effect, FileSystem, Logger, Path, Queue } from 'effect'
import { KeeperClient } from '../src/keeper/client.ts'
import { live, scratch, session, spawns } from './harness.ts'

const keeperId = 'session-0c1b5f0e6a3f4c58'
const bootLine = 'the output files of ended warm sessions'

/** The number a log line carries under `key`: the annotations of a line are JSON once the format is asked for it. */
const numberIn = (line: string, key: string) => Number(new RegExp(`"${key}":(\\d+)`, 'u').exec(line)?.[1] ?? Number.NaN)

describe('the start of a server', () => {
  live(
    'counts the output files of ended warm sessions from the folder alone, before it reads one of them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = path.join(path.dirname(KeeperClient.recordOf({ home: dirs.home, path, runId: 'any' })), keeperId + '.spool.jsonl')
        yield* fs.makeDirectory(path.dirname(file), { recursive: true })
        // A spool of a real size that the start's own count must never read: reading it is the work this test refuses.
        yield* fs.writeFileString(file, 'x'.repeat(256 * 1024))
        const size = Number((yield* fs.stat(file)).size)
        // How many times the spool was opened, and how many had been when the start wrote its own line.
        let opened = 0
        let openedAtLine = Number.NaN
        const files = (real: FileSystem.FileSystem): FileSystem.FileSystem => ({
          ...real,
          open: (target, options) => {
            if (target.includes('.spool.jsonl')) opened += 1

            return real.open(target, options)
          },
        })
        const seen = yield* Queue.unbounded<{ readonly opened: number; readonly files: number; readonly bytes: number }>()
        const logger = Logger.make<unknown, void>(options => {
          const line = JSON.stringify(options.message)
          if (!line.includes(bootLine)) return
          openedAtLine = opened
          Queue.offerUnsafe(seen, { opened, files: numberIn(line, 'files'), bytes: numberIn(line, 'bytes') })
        })

        yield* session(
          { ...dirs, mode: 'claude', keepers: true, files },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const counted = yield* Effect.andThen(kernel.invoke(runsRecover, {}), Queue.take(seen)).pipe(Effect.timeout('20 seconds'))

            assert.deepStrictEqual(counted, { opened: 0, files: 1, bytes: size }, 'the start counts the folder, then reads it')
            assert.strictEqual(openedAtLine, 0, 'no spool is opened before the start has said what they take')
          }),
        ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))
      }),
    spawns(1),
  )
})
