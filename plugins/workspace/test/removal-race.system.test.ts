import { assert, describe, it } from '@effect/vitest'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { withInvocation } from '@notrecode/kernel/invocation'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Deferred, Effect, Exit, Fiber, FileSystem, Option, Scope } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { workspacesCreate, workspacesGet, workspacesRemove } from '../src/contracts.ts'
import { asThread, executable, initRepo, services, workspaceKernel } from './harness.ts'

/**
 * Removals of thread workspaces while other work touches the same folder. The process spawner is the test's own: every
 * program runs for real, and before one of them the test may hold it until the test releases it. No check waits on a
 * clock, except the two that something does NOT answer yet: those get one bounded wait each.
 */

type Before = (command: ChildProcess.Command) => Effect.Effect<void>

/** What the test does before a program starts; a test swaps `current` while the kernel runs. */
interface Gate {
  current: Before
}

/** The spawner the kernel gets: each program runs for real, after `before.current` for it has finished. */
const gating = (real: ChildProcessSpawner.ChildProcessSpawner['Service'], before: Gate) =>
  ChildProcessSpawner.make(command => Effect.suspend(() => before.current(command)).pipe(Effect.andThen(real.spawn(command))))

/** The program and its arguments, `[]` for a command that is not a plain program. */
const wordsOf = (command: ChildProcess.Command): ReadonlyArray<string> =>
  ChildProcess.isStandardCommand(command) ? [command.command, ...command.args.map(word => (typeof word === 'string' ? word : '(hidden)'))] : []

/** A listing of the folder's files: the step between the removal's first check and its second. */
const isListing = (command: ChildProcess.Command) => {
  const words = wordsOf(command)
  return words.includes('ls-files') || words.includes('file')
}

/** The `rm` that deletes a folder. */
const isDeleteOf = (command: ChildProcess.Command, folder: string) => {
  const words = wordsOf(command)
  return words[0] === 'rm' && words.includes(folder)
}

const threadWithFolder = (kernel: KernelShape, project: string, title: string) =>
  Effect.gen(function* () {
    const thread = yield* kernel.invoke(threadsCreate, { title, project })
    const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project }).pipe(withInvocation(asThread(thread.id)))

    return { thread: thread.id, folder: workspace.path }
  })

describe('removing a thread workspace while work touches its folder', () => {
  it.live('a process that starts working in the folder after the first check refuses the removal, and the folder and record stay', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const real = yield* ChildProcessSpawner.ChildProcessSpawner
      const outer = yield* Effect.scope
      const sleep = yield* executable('sleep')
      const before: Gate = { current: () => Effect.void }
      const kernel = yield* workspaceKernel({ plugins: [threadsPlugin] }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, gating(real, before)),
      )
      const { root } = yield* initRepo
      const { thread, folder } = yield* threadWithFolder(kernel, root, 'race a')

      // Once the removal has made its first check and lists the folder, a process starts there: the second check must see it.
      let started = false
      before.current = command => {
        if (started || !isListing(command)) return Effect.void
        started = true

        return real.spawn(ChildProcess.make(sleep, ['30'], { cwd: folder })).pipe(Effect.provideService(Scope.Scope, outer), Effect.asVoid, Effect.orDie)
      }
      const exit = yield* kernel.invoke(workspacesRemove, { thread, confirm: true }).pipe(withInvocation(asThread(thread)), Effect.exit)
      before.current = () => Effect.void

      assert.isTrue(started, 'the process started after the first check')
      assert.isTrue(Exit.isFailure(exit), 'the removal is refused')
      assert.include(String(exit), 'WorkspaceInUse')
      assert.isTrue(yield* fs.exists(folder), 'the folder stays')
      assert.isTrue(Exit.isSuccess(yield* kernel.invoke(workspacesGet, { thread }).pipe(withInvocation(asThread(thread)), Effect.exit)), 'the record stays')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('while a removal is held at its delete, the thread root does not answer, and it answers once the removal ends', () =>
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner
      const before: Gate = { current: () => Effect.void }
      const kernel = yield* workspaceKernel({ plugins: [threadsPlugin] }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, gating(real, before)),
      )
      const { root } = yield* initRepo
      const { thread, folder } = yield* threadWithFolder(kernel, root, 'race b')

      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      before.current = command =>
        isDeleteOf(command, folder) ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)), Effect.asVoid) : Effect.void

      const removal = yield* Effect.forkChild(kernel.invoke(workspacesRemove, { thread, confirm: true }).pipe(withInvocation(asThread(thread))))
      yield* Deferred.await(entered)

      // Held at the delete: the root must wait. Not answering is checked with one bounded wait, the only clock in this test.
      const asked = yield* Effect.forkChild(kernel.invoke(workspaceRoot, {}).pipe(withInvocation(asThread(thread))))
      const early = yield* Fiber.join(asked).pipe(Effect.timeout('500 millis'), Effect.exit)
      assert.isTrue(Exit.isFailure(early), 'the root does not answer while the removal is held')

      yield* Deferred.succeed(release, undefined)
      const removed = yield* Fiber.join(removal)
      assert.strictEqual(removed.thread, thread)
      // The root was read before the wait: it answers the same folder, which is gone now, so tools refuse rather than edit the project.
      const answer = yield* Fiber.join(asked)
      assert.strictEqual(answer.root, folder)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('two removals of two threads at once both end', () =>
    Effect.gen(function* () {
      const kernel = yield* workspaceKernel({ plugins: [threadsPlugin] })
      const { root } = yield* initRepo
      const first = yield* threadWithFolder(kernel, root, 'race c1')
      const second = yield* threadWithFolder(kernel, root, 'race c2')

      const both = yield* Effect.all(
        [first, second].map(({ thread }) => kernel.invoke(workspacesRemove, { thread, confirm: true }).pipe(withInvocation(asThread(thread)))),
        { concurrency: 'unbounded' },
      ).pipe(Effect.timeout('60 seconds'), Effect.option)
      assert.isTrue(Option.isSome(both), 'neither removal waits for the other forever')
      assert.deepStrictEqual(
        Option.getOrThrow(both).map(removed => removed.thread),
        [first.thread, second.thread],
      )
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
