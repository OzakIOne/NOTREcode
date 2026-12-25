import { captureProcess, captureProcessTail } from '@notrecode/kernel/bounded-output'
import { Context, Duration, Effect, Option } from 'effect'
import { ChildProcessSpawner } from 'effect/process'

/**
 * The process runner and the git store lookup that the queue's checks share. This module imports nothing from the queue's
 * contracts, so a check that only needs a git folder does not load the threads contract with it.
 */

/** `whenCut: 'tail'` for a check that reads only the exit code or a log: a cut answer keeps its end instead of failing. */
export const run = (input: {
  readonly spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly timeout?: Duration.Input | undefined
  readonly maxBytes?: number | undefined
  readonly whenCut?: 'tail' | undefined
}) =>
  (input.whenCut === 'tail' ? captureProcessTail : captureProcess)({
    command: input.command,
    args: input.args,
    cwd: input.cwd,
    timeout: input.timeout ?? '1 minute',
    maxBytes: input.maxBytes ?? 64 * 1024,
  }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner))

/** The git store behind the jj checkout `repo` (a colocated `.git` or the store inside `.jj`), or none when jj cannot name one. */
export const gitStoreOf = Effect.fn('checkout git store')(function* (input: {
  readonly spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>
  readonly repo: string
}) {
  const ran = yield* run({
    spawner: input.spawner,
    command: 'jj',
    args: ['--no-pager', '--color=never', 'git', 'root', '--ignore-working-copy'],
    cwd: input.repo,
  }).pipe(Effect.option)
  const result = Option.getOrUndefined(ran)

  if (result === undefined || result.exitCode !== 0 || result.stdout.trim() === '') return Option.none<string>()
  return Option.some(result.stdout.trim())
})
