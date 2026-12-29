import { isLoaded, Kernel } from '@notrecode/kernel/kernel-service'
import { threadsReadable } from '@notrecode/threads/facts'
import { Effect } from 'effect'

/**
 * The threads among `threads` the reader may not read, asked of `threads.readable` (the threads plugin decides who reads a
 * thread). None without the threads plugin. A decision that fails ends the read: the rows are never shown whole.
 * Server only: the browser panel loads `question-board.ts`, which must not reach the kernel.
 */
export const unreadableThreadsOf = (threads: ReadonlyArray<string>): Effect.Effect<ReadonlySet<string>, never, Kernel> =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    if (threads.length === 0 || !(yield* isLoaded(kernel, threadsReadable.id))) return new Set<string>()
    const read = new Set((yield* kernel.invoke(threadsReadable, { threads: [...threads] })).threads)

    return new Set(threads.filter(thread => !read.has(thread)))
  }).pipe(Effect.orDie)
