import type { KernelShape } from '@notrecode/kernel'
import { threadsGet } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import type { VcsWorkspace } from './vcs-contracts.ts'

/**
 * What a workspace whose working copy a revision is should be called: a thread's own workspace is a directory named
 * `thread-<id>`, which is no name to read in a graph, so it takes the thread's title. The title comes
 * from `threads.get` through the kernel — the threads plugin's operation, never its storage — because a graph with no
 * threads plugin (or one whose thread is gone) still draws. An id prefix resolves the same thread, and one nothing
 * matches leaves the id's short form; the workspace name itself is never lost (the chip keeps it in its tooltip).
 */

/** `thread-<id>`: the workspace a thread owns, named the way `workspaces.create` names it. */
const threadOwned = /^thread-(.+)$/

/** How much of an id nothing resolved shows: the same prefix `threads.get` needs, so a reader can still find the thread. */
const shortIdLength = 8

const shortId = (id: string) => (id.length <= shortIdLength ? id : id.slice(0, shortIdLength))

/**
 * The label of each of `names`, by name. A name a thread owns (`thread-<id>`) reads its thread's title; a thread that
 * does not answer leaves a short id; any other workspace keeps its name.
 */
export const workspaceLabels = (input: {
  readonly kernel: KernelShape
  readonly names: ReadonlyArray<string>
}): Effect.Effect<ReadonlyMap<string, VcsWorkspace>> =>
  Effect.forEach(new Set(input.names), (name): Effect.Effect<[string, VcsWorkspace]> => {
    const owned = threadOwned.exec(name)
    if (owned === null) return Effect.succeed([name, { name, label: name, thread: null }])
    const id = owned[1] ?? ''
    return input.kernel.invoke(threadsGet, { thread: id }).pipe(
      Effect.map((thread): [string, VcsWorkspace] => [name, { name, label: thread.title, thread: thread.id }]),
      Effect.orElseSucceed((): [string, VcsWorkspace] => [name, { name, label: shortId(id), thread: null }]),
    )
  }).pipe(Effect.map(entries => new Map(entries)))
