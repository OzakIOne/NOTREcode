import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { makeGit } from '../src/git.ts'
import { makeJj } from '../src/jj.ts'

/**
 * 2026-12-23: a killed process left half a `packed-refs.lock` behind, and 70 jj commands waited on the repository while
 * the pages asked again every few seconds. A deadline ends the caller's wait, never a command that may be writing refs;
 * and one read that keeps being asked holds one process, not one per ask. The programs here stand in for a slow `jj` and
 * `git`: they do half of their work, wait for a file the test writes, then do the rest.
 */
const slowProgram = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'ref-write-deadline-' })
  const command = `${directory}/slow`
  const script = [
    '#!/bin/sh',
    'printf "<" >> "$LOG"',
    'while [ ! -e "$GO" ] && [ -d "$(dirname "$GO")" ]; do sleep 0.02; done',
    'printf ">" >> "$LOG"',
    'printf answer',
  ]
  yield* fs.writeFileString(command, `${script.join('\n')}\n`)
  yield* fs.chmod(command, 0o755)
  const environment = { LOG: `${directory}/log`, GO: `${directory}/go` }
  const log = fs.readFileString(environment.LOG).pipe(Effect.orElseSucceed(() => ''))
  const until = (expected: string, tries = 200): Effect.Effect<string> =>
    Effect.flatMap(log, text => (text === expected || tries <= 0 ? Effect.succeed(text) : Effect.delay(until(expected, tries - 1), '20 millis')))

  return { command, directory, environment, log, until, finish: fs.writeFileString(environment.GO, '') }
})

describe('a deadline on a command that writes refs', () => {
  it.live('a jj write past its deadline fails for the caller and still runs to its end', () =>
    Effect.gen(function* () {
      const program = yield* slowProgram
      const jj = yield* makeJj({ command: program.command, environment: program.environment, timeoutMs: 1000 })
      const failed = yield* Effect.flip(jj.text(['git', 'fetch'], { cwd: program.directory }))
      assert.include(failed.hint, 'left to finish')
      assert.strictEqual(yield* program.log, '<', 'the command had started')
      yield* program.finish
      assert.strictEqual(yield* program.until('<>'), '<>', 'nothing killed it')
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  )

  it.live('a git write past its deadline does too, and a git read is still killed', () =>
    Effect.gen(function* () {
      const program = yield* slowProgram
      const git = yield* makeGit({ command: program.command, environment: program.environment, timeoutMs: 1000 })
      const read = yield* Effect.flip(git.text(['rev-parse', 'HEAD'], { cwd: program.directory }))
      assert.notInclude(read.hint, 'left to finish')
      const failed = yield* Effect.flip(git.text(['fetch', 'origin'], { cwd: program.directory }))
      assert.include(failed.hint, 'left to finish')
      yield* program.finish
      assert.strictEqual(yield* program.until('<<>'), '<<>', 'only the write reached its end')
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  )

  it.live('a status asked again and again while the repository is locked keeps one process', () =>
    Effect.gen(function* () {
      const program = yield* slowProgram
      const jj = yield* makeJj({ command: program.command, environment: program.environment, timeoutMs: 500 })
      const status = jj.text(['status'], { cwd: program.directory })
      yield* Effect.forEach([1, 2, 3, 4], () => Effect.flip(status), { discard: true })
      assert.strictEqual(yield* program.log, '<', 'four asks, one process')
      yield* program.finish
      assert.strictEqual(yield* program.until('<><>'), '<><>', 'the three that waited shared one more')
      assert.strictEqual(yield* status, 'answer', 'and the next ask is answered')
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  )
})
