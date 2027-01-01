import { Context, Effect, Option } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { gitStoreOf, run } from './checkout-git.ts'
import { LandingQueueUnavailable, LandingWriteFailed } from './contracts.ts'

/**
 * Refuses a line at enqueue time when it would not merge onto the queue's base branch on origin, so a conflict costs the author one command
 * instead of a landing slot. `git merge-tree --write-tree` merges in memory: it reads the queue repo's object store and
 * writes nothing to any working copy, bookmark or operation log.
 */

/** The git store behind the jj checkout `repo`: a colocated `.git` or the store inside `.jj`. */
export const gitDirOf = Effect.fn('mergeability git dir')(function* (input: {
  readonly spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>
  readonly repo: string
}) {
  const store = yield* gitStoreOf({ spawner: input.spawner, repo: input.repo })
  if (Option.isNone(store))
    return yield* Effect.fail(
      new LandingQueueUnavailable({
        message: `the queue repo ${input.repo} has no git store jj can name`,
        hint: 'Point `integration-queue.fleet.repo` at a jj checkout with the git backend (`jj git root` answers there).',
      }),
    )

  return store.value
})

/** Answers when `id` merges cleanly onto the base branch on origin (`main` unless the queue names another); otherwise refuses with the conflicted files and the fix. */
export const requireMergeable = Effect.fn('mergeability check')(function* (input: {
  readonly spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>
  readonly repo: string
  readonly id: string
  readonly base?: string
}) {
  const base = input.base ?? 'main'
  const gitDir = yield* gitDirOf(input)
  const ran = yield* run({
    spawner: input.spawner,
    command: 'git',
    args: ['--git-dir', gitDir, 'merge-tree', '--write-tree', '--name-only', '--no-messages', `refs/remotes/origin/${base}`, input.id],
    whenCut: 'tail',
  }).pipe(
    Effect.mapError(
      error =>
        new LandingWriteFailed({ message: `git merge-tree could not run: ${error.message}`, hint: 'Check that `git` answers in a shell here, then retry.' }),
    ),
  )
  if (ran.exitCode === 0) return
  // git exits 1 for a conflict, and also for a commit or branch it does not have: then it prints no tree and no files.
  if (ran.exitCode !== 1 || ran.stdout.trim() === '')
    return yield* Effect.fail(
      new LandingWriteFailed({
        message: `the mergeability check of ${input.id} against ${base}@origin failed: ${ran.stderr.trim()}`,
        hint: `Run \`jj git fetch\` in the queue repo so ${base}@origin and the commit are both there, then enqueue again.`,
      }),
    )
  const files = ran.stdout.trim().split('\n').slice(1).filter(Boolean)

  return yield* Effect.fail(
    new LandingWriteFailed({
      message: `${input.id} does not rebase cleanly onto ${base}@origin; conflicted files: ${files.join(', ')}`,
      hint: `Run \`jj rebase -d ${base}@origin\` on the line, resolve the conflicts, then enqueue the new commit id. Nothing was appended.`,
    }),
  )
})
