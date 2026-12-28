import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { pipedProgram } from '../src/child.ts'
import { live, scratch, word } from './harness.ts'

describe('pipedProgram stderr', () => {
  it.live(
    'returns the stderr kept so far when stderr stays open after the program ends',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const pidFile = dir.path('holder.pid')
          const body = ['( exec sleep 8 ) >/dev/null &', `printf '%s\\n' "$!" > ${word(pidFile)}`, `printf 'kept line\\n' >&2`, 'exit 0'].join('\n')
          const helper = yield* pipedProgram({
            program: '/bin/sh',
            args: ['-c', body],
            what: 'the test stand-in',
            hint: 'test stand-in',
            stderrWaitMs: 50,
          })

          const text = yield* helper.stderr
          assert.include(text, 'kept line')
          const pid = Number((yield* fs.readFileString(pidFile)).trim())
          yield* Effect.sync(() => {
            try {
              process.kill(pid, 'SIGKILL')
            } catch {
              // the background holder may already have ended
            }
          })
        }),
      ),
    5_000,
  )
})
