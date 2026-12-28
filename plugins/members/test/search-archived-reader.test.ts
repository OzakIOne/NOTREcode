import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { threadsPlugin } from '@notrecode/threads'
import { type MessagePart, messagesSend, threadsArchive, threadsCreate, threadsSearch } from '@notrecode/threads/contracts'
import { makeMessageArchive } from '@notrecode/threads/message-archive'
import { threadsArchiveMessages } from '@notrecode/threads/message-archive-contracts'
import { Effect, Layer, Option } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { membersAdd, orgsCreate, orgsProjectsAdd, threadsShare } from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { database, root } from './harness.ts'

/** The database file plus the file system the archive writes beside it. */
const onDisk = Layer.mergeAll(database, NodeFileSystem.layer, NodePath.layer)

const as = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })

/** A browser session of an invitation that may only read. */
const viewer = as('guest:inv_v:1')

const background = JSON.stringify({ id: 'agent-loop', kind: 'service', installation: null })

const stopped: ReadonlyArray<MessagePart> = [{ _tag: 'Text', text: 'stopped a background command: pnpm harbour.', redacted: 'stopped a background command.' }]

/** A thread whose background command messages are archived, with the stored words in their entries from before the shown-words column. */
const archivedBackground = (kernel: KernelShape, shareWith = 'guest:inv_v:*') =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const thread = yield* kernel.invoke(threadsCreate, { title: 'Background' }).pipe(withInvocation(root))
    yield* Effect.forEach(
      [1, 2, 3],
      seq =>
        Effect.gen(function* () {
          const id = `${thread.id}-s${seq}`
          yield* sql`INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at)
            VALUES (${id}, ${thread.id}, ${seq}, ${JSON.stringify(stopped)}, ${background}, NULL, 'corr', 1000)`
          yield* sql`INSERT INTO thread_search_entries (id, thread_id, kind, text) VALUES (${id}, ${thread.id}, 'message', 'stopped a background command: pnpm harbour.')`
        }),
      { discard: true },
    )
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'gamma newest' }] }).pipe(withInvocation(root))
    yield* kernel.invoke(threadsShare, { thread: thread.id, with: shareWith, rights: ['read'] }).pipe(withInvocation(root))
    yield* kernel.invoke(threadsArchive, { thread: thread.id }).pipe(withInvocation(root))
    yield* TestClock.adjust('31 days')
    yield* kernel.invoke(threadsArchiveMessages, { apply: true }).pipe(withInvocation(root))
    yield* sql`UPDATE thread_cold_messages SET shown_words = 0 WHERE thread_id = ${thread.id}`
    // The walk of the 31 days corrected the entries before the archive: they go back to the stored words, so the hold is what corrects them.
    yield* sql`UPDATE thread_search_entries SET text = 'stopped a background command: pnpm harbour.' WHERE id LIKE ${`${thread.id}-s%`} AND kind = 'message'`

    return thread.id
  })

describe('threads.search for a reader who may not approve, over an archived background command', () => {
  it.effect('such a reader finds no stored word of it, the same answer as for a word nowhere, until the background hold has run', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'] })])
      const thread = yield* archivedBackground(kernel)

      const stored = yield* kernel.invoke(threadsSearch, { query: 'harbour', includeArchived: true }).pipe(withInvocation(viewer))
      const nowhere = yield* kernel.invoke(threadsSearch, { query: 'zzqxnowhere', includeArchived: true }).pipe(withInvocation(viewer))
      assert.deepStrictEqual(stored, nowhere)
      assert.deepStrictEqual(stored.hits, [])

      const owner = yield* kernel.invoke(threadsSearch, { query: 'harbour', includeArchived: true }).pipe(withInvocation(root))
      assert.include(
        owner.hits.map(hit => hit.thread.id),
        thread,
        'the owner reads the stored words before the background hold has run',
      )
    }).pipe(Effect.provide(onDisk)),
  )

  it.effect('after the background hold, such a reader finds the shown words of it and not the stored ones', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'] })])
      const thread = yield* archivedBackground(kernel)
      const sql = yield* SqlClient.SqlClient
      const stored = yield* sql<{ text: string }>`SELECT text FROM thread_search_entries WHERE id LIKE ${`${thread}-s%`} AND kind = 'message'`
      assert.isTrue(
        stored.length > 0 && stored.every(row => row.text === 'stopped a background command: pnpm harbour.'),
        'the entries hold the stored words before the hold',
      )
      const archive = yield* makeMessageArchive()
      assert.isTrue(Option.isSome(archive))
      if (Option.isSome(archive)) yield* archive.value.holdShownWords()

      const shown = yield* kernel.invoke(threadsSearch, { query: 'stopped', includeArchived: true }).pipe(withInvocation(viewer))
      assert.deepStrictEqual(
        shown.hits.map(hit => [hit.thread.id, hit.snippet]),
        [[thread, 'stopped a background command.']],
      )
      assert.deepStrictEqual((yield* kernel.invoke(threadsSearch, { query: 'harbour', includeArchived: true }).pipe(withInvocation(viewer))).hits, [])
    }).pipe(Effect.provide(onDisk)),
  )
})

describe('threads.search asks the approval of the whole caller, not of one thread', () => {
  it.effect('a member who may approve in their own project and reads an archived thread searches the words the caller is shown', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'] })])
      yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'reader', role: 'admin' }).pipe(withInvocation(root))
      yield* kernel.invoke(orgsProjectsAdd, { org: 'acme', project: 'api' }).pipe(withInvocation(root))
      const reader = as('reader')
      const own = yield* kernel.invoke(threadsCreate, { title: 'Own', project: 'api' }).pipe(withInvocation(reader))
      const thread = yield* archivedBackground(kernel, 'reader')
      // The invocation names the caller's own thread, where the caller may approve.
      const scoped: Invocation = { ...reader, scope: { thread: own.id } }

      const stored = yield* kernel.invoke(threadsSearch, { query: 'harbour', includeArchived: true }).pipe(withInvocation(scoped))
      const nowhere = yield* kernel.invoke(threadsSearch, { query: 'zzqxnowhere', includeArchived: true }).pipe(withInvocation(scoped))
      assert.deepStrictEqual(stored, nowhere, 'the answer does not tell that the word is stored')
      assert.deepStrictEqual(stored.hits, [], `thread ${thread} shows no stored word`)
    }).pipe(Effect.provide(onDisk)),
  )
})
