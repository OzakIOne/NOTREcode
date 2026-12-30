import { processState } from '@notrecode/kernel/process-state'
import { Context, Effect, Semaphore } from 'effect'

const locks = processState({ key: '@notrecode/workspace/removal-lock#locks', make: () => new Map<string, Semaphore.Semaphore>() })

/** Set within a removal: what it asks about other threads' folders must not wait for a removal, its own or one that waits for it. */
const Removing = Context.Reference<boolean>('notrecode/workspace/Removing', { defaultValue: () => false })

/** One removal of a thread's workspace at a time, from its first check until its folder and its record are gone. */
const hold =
  (thread: string) =>
  <A, E, R>(removal: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const lock = locks.get(thread) ?? Semaphore.makeUnsafe(1)
      locks.set(thread, lock)

      return lock.withPermits(1)(Effect.provideService(removal, Removing, true))
    })

/** Waits until no removal of this thread's workspace is under way, so no run starts to work in a folder being deleted. */
const settled = Effect.fn('workspace removal wait')(function* (thread: string) {
  const lock = locks.get(thread)
  if (lock === undefined || (yield* Removing)) return
  yield* lock.withPermits(1)(Effect.void)
})

export class RemovalLock {
  static readonly hold = hold
  static readonly settled = settled
}
