import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentContext } from '@notrecode/agent-loop/context'
import { commentAnchor } from '@notrecode/comments/anchors'
import {
  commentsAdd,
  commentsAnchorKinds,
  commentsEdit,
  commentsList,
  commentsResolve,
  commentsWatch,
  type ThreadComments,
} from '@notrecode/comments/contracts'
import { type InboxEvent, inboxList, inboxWatch } from '@notrecode/inbox/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Queue, Ref, Stream } from 'effect'
import { scratch, session } from './harness.ts'

/**
 * Comments end to end on the runtime a release boots (multiplayer M7): discussions anchored on a thread's messages, with
 * replies and Resolve, kept apart from the messages so the agent never reads them.
 */

const as = (id: string) => withInvocation({ participant: { id, kind: 'human' }, scope: {}, correlationId: `test:${id}` })

const text = (value: string) => [{ _tag: 'Text' as const, text: value }]

/** A project folder holding `src/a.ts`, for comments on its lines. */
const project = (lines: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-comments-project-' })
    yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
    const file = path.join(root, 'src', 'a.ts')
    yield* fs.writeFileString(file, `${lines.join('\n')}\n`)

    return { root, write: (next: ReadonlyArray<string>) => fs.writeFileString(file, `${next.join('\n')}\n`) }
  })

describe('comments', () => {
  it.live('resolves several message comments in one messages.list page walk', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const reads = yield* Ref.make(0)
      const counter = definePlugin({
        id: 'comment-page-counter',
        version: '0.1.0',
        operations: [],
        setup: Effect.succeed([
          contribute(messagesList).finalize({
            name: 'count-comment-pages',
            band: 'outermost',
            map: page =>
              Effect.as(
                Ref.update(reads, count => count + 1),
                page,
              ),
          }),
        ]),
      })
      yield* session(
        { home: dirs.home, plugins: [counter] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const { id: thread } = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          for (const word of ['first', 'second', 'third']) {
            const message = yield* kernel.invoke(messagesSend, { thread, parts: text(word) }).pipe(as('sam'))
            yield* kernel.invoke(commentsAdd, { thread, message: message.id, text: 'why?' }).pipe(as('lee'))
          }
          yield* Ref.set(reads, 0)
          const listed = yield* kernel.invoke(commentsList, { thread })
          assert.deepStrictEqual(
            listed.comments.map(comment => comment.anchorState),
            ['current', 'current', 'current'],
          )
          assert.strictEqual(yield* Ref.get(reads), 1)
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('keeps discussions per message: start, reply, resolve, reopen; never on a message the thread does not hold', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          const first = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Use a queue for the retries') }).pipe(as('sam'))
          const second = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Then cap them at three') }).pipe(as('sam'))

          const opened = yield* kernel.invoke(commentsAdd, { thread: thread.id, message: first.id, text: '  why not a lock?  ' }).pipe(as('lee'))
          assert.deepInclude(opened, { thread: thread.id, parent: null, text: 'why not a lock?', resolvedAt: null })
          assert.deepInclude(opened.anchor, { kind: 'message', id: first.id, excerpt: 'Use a queue for the retries' }, 'the excerpt is the message')
          assert.strictEqual(opened.author.id, 'lee')

          const reply = yield* kernel
            .invoke(commentsAdd, { thread: thread.id, message: first.id, text: 'a lock blocks the loop', replyTo: opened.id })
            .pipe(as('sam'))
          assert.strictEqual(reply.parent, opened.id, 'a reply joins the discussion')
          const nested = yield* kernel.invoke(commentsAdd, { thread: thread.id, message: first.id, text: 'fair', replyTo: reply.id }).pipe(as('lee'))
          assert.strictEqual(nested.parent, opened.id, 'a reply to a reply joins the first comment: one level, as Linear')
          yield* kernel.invoke(commentsAdd, { thread: thread.id, message: second.id, text: 'three is arbitrary' }).pipe(as('lee'))

          const onFirst = yield* kernel.invoke(commentsList, { thread: thread.id, message: first.id })
          assert.deepStrictEqual(
            onFirst.comments.map(comment => comment.text),
            ['why not a lock?', 'a lock blocks the loop', 'fair'],
          )
          assert.lengthOf((yield* kernel.invoke(commentsList, { thread: thread.id })).comments, 4)
          assert.isTrue(onFirst.canComment, 'without the members plugin nobody is refused')

          const resolved = yield* kernel.invoke(commentsResolve, { thread: thread.id, comment: nested.id, resolved: true }).pipe(as('sam'))
          assert.strictEqual(resolved.id, opened.id, 'any comment names its discussion')
          assert.strictEqual(resolved.resolvedBy?.id, 'sam')
          assert.isNumber(resolved.resolvedAt)
          const reopened = yield* kernel.invoke(commentsResolve, { thread: thread.id, comment: opened.id, resolved: false }).pipe(as('lee'))
          assert.deepInclude(reopened, { resolvedAt: null, resolvedBy: null })

          const elsewhere = yield* Effect.flip(kernel.invoke(commentsAdd, { thread: thread.id, message: 'no-such-message', text: 'x' }))
          assert.strictEqual(elsewhere._tag, 'CommentAnchorUnknown')
          const wrongDiscussion = yield* Effect.flip(kernel.invoke(commentsAdd, { thread: thread.id, message: second.id, text: 'x', replyTo: opened.id }))
          assert.strictEqual(wrongDiscussion._tag, 'CommentNotFound', 'a reply stays on its discussion’s message')
          const missing = yield* Effect.flip(kernel.invoke(commentsResolve, { thread: thread.id, comment: 'nope', resolved: true }))
          assert.strictEqual(missing._tag, 'CommentNotFound')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('only the author edits a comment: the words change, it reads edited, and the watch tells every page', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          const message = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Use a queue for the retries') }).pipe(as('sam'))
          const opened = yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: 'why not a lock' }).pipe(as('lee'))
          const reply = yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: 'a lock blocks', replyTo: opened.id }).pipe(as('sam'))
          assert.isNull(opened.editedAt, 'a new comment was never edited')

          const lees = yield* kernel.invoke(commentsList, { thread: thread.id }).pipe(as('lee'))
          assert.deepStrictEqual(lees.editable, [opened.id], 'Lee may edit her own comment, not Sam’s')
          assert.isTrue(lees.canSend, 'without the members plugin anyone may write in the composer')

          const seen = yield* Queue.unbounded<ThreadComments>()
          yield* kernel.stream(commentsWatch, { thread: thread.id }).pipe(
            Stream.runForEach(event => Queue.offer(seen, event)),
            as('sam'),
            Effect.forkScoped,
          )
          assert.deepStrictEqual((yield* Queue.take(seen)).editable, [reply.id], 'the watch names the comments its reader wrote')

          const edited = yield* kernel.invoke(commentsEdit, { thread: thread.id, comment: opened.id, text: '  why not a lock?  ' }).pipe(as('lee'))
          assert.deepInclude(edited, { id: opened.id, text: 'why not a lock?', parent: null, createdAt: opened.createdAt })
          assert.isNumber(edited.editedAt)
          const after = yield* Queue.take(seen)
          assert.deepStrictEqual(
            after.comments.map(comment => [comment.text, comment.editedAt === null]),
            [
              ['why not a lock?', false],
              ['a lock blocks', true],
            ],
            'every page reads the new words, marked edited',
          )

          const refused = yield* Effect.flip(kernel.invoke(commentsEdit, { thread: thread.id, comment: opened.id, text: 'hijacked' }).pipe(as('sam')))
          assert.strictEqual(refused._tag, 'CommentNotYours', 'only the author edits a comment')
          const missing = yield* Effect.flip(kernel.invoke(commentsEdit, { thread: thread.id, comment: 'nope', text: 'x' }).pipe(as('lee')))
          assert.strictEqual(missing._tag, 'CommentNotFound')
          const listed = yield* kernel.invoke(commentsList, { thread: thread.id, message: message.id })
          assert.strictEqual(listed.comments[0]?.text, 'why not a lock?', 'the refused edit changed nothing')
        }).pipe(Effect.scoped),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a comment on a diff line keeps its excerpt and reads Outdated once that line is edited', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const folder = yield* project(['const a = 1', 'const retries = 3', 'export { a }'])
      yield* session(
        { home: dirs.home, project: folder.root },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review', project: folder.root })

          const opened = yield* kernel.invoke(commentsAdd, { thread: thread.id, path: 'src/a.ts', line: 2, text: 'why three?' }).pipe(as('lee'))
          assert.deepInclude(opened.anchor, { kind: 'diffLine', id: 'src/a.ts:2', excerpt: 'const retries = 3' }, 'the excerpt is the line')
          assert.strictEqual(opened.anchorState, 'current')
          const onLine = yield* kernel.invoke(commentsList, { thread: thread.id, path: 'src/a.ts', line: 2 }).pipe(as('lee'))
          assert.deepStrictEqual(
            onLine.comments.map(comment => comment.text),
            ['why three?'],
          )

          yield* folder.write(['const a = 1', 'const retries = 3', 'export { a, retries }'])
          const otherLine = yield* kernel.invoke(commentsList, { thread: thread.id }).pipe(as('lee'))
          assert.strictEqual(otherLine.comments[0]?.anchorState, 'current', 'an edit elsewhere in the file leaves the comment current')

          yield* folder.write(['// header', 'const a = 1', 'const retries = 3', 'export { a, retries }'])
          const moved = (yield* kernel.invoke(commentsList, { thread: thread.id, path: 'src/a.ts', line: 3 }).pipe(as('lee'))).comments[0]
          assert.strictEqual(moved?.anchorState, 'current')
          assert.strictEqual(moved?.anchor.id, 'src/a.ts:3')
          assert.strictEqual(moved?.id, opened.id)

          yield* folder.write(['const a = 1', 'const retries = 5', 'export { a, retries }'])
          const edited = (yield* kernel.invoke(commentsList, { thread: thread.id }).pipe(as('lee'))).comments[0]
          assert.strictEqual(edited?.anchorState, 'outdated', 'the edited line marks the comment Outdated')
          assert.strictEqual(edited?.anchor.excerpt, 'const retries = 3', 'and it keeps the line as it was')

          const reply = yield* kernel
            .invoke(commentsAdd, { thread: thread.id, path: 'src/a.ts', line: 2, text: 'five now', replyTo: opened.id })
            .pipe(as('sam'))
          assert.strictEqual(reply.parent, opened.id, 'an outdated discussion still takes replies')

          const past = yield* Effect.flip(kernel.invoke(commentsAdd, { thread: thread.id, path: 'src/a.ts', line: 40, text: 'x' }))
          assert.strictEqual(past._tag, 'CommentAnchorUnknown', 'a line past the end of the file is refused')
          const none = yield* Effect.flip(kernel.invoke(commentsAdd, { thread: thread.id, path: 'src/missing.ts', line: 1, text: 'x' }))
          assert.strictEqual(none._tag, 'CommentAnchorUnknown', 'so is a file the workspace does not hold')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a comment on a tool call quotes the call; an unknown call is refused', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          yield* kernel
            .invoke(messagesSend, {
              thread: thread.id,
              parts: [{ _tag: 'ToolCall', callId: 'call-1', tool: 'shell.run', input: { command: 'rm -rf build && pnpm build' } }],
            })
            .pipe(as('agent'))

          const opened = yield* kernel.invoke(commentsAdd, { thread: thread.id, toolCall: 'call-1', text: 'why wipe build?' }).pipe(as('lee'))
          assert.deepInclude(opened.anchor, { kind: 'toolCall', id: 'call-1', excerpt: 'shell.run rm -rf build && pnpm build' })
          assert.strictEqual(opened.anchorState, 'current', 'a recorded call never changes')
          const onCall = yield* kernel.invoke(commentsList, { thread: thread.id, toolCall: 'call-1' })
          assert.lengthOf(onCall.comments, 1)
          assert.lengthOf((yield* kernel.invoke(commentsList, { thread: thread.id, message: 'call-1' })).comments, 0, 'a call is not a message')

          const unknown = yield* Effect.flip(kernel.invoke(commentsAdd, { thread: thread.id, toolCall: 'call-404', text: 'x' }))
          assert.strictEqual(unknown._tag, 'CommentAnchorUnknown')
          const both = yield* Effect.flip(kernel.invokeEncoded('comments.add', { thread: thread.id, toolCall: 'call-1', message: 'm', text: 'x' }))
          assert.include(JSON.stringify(both), 'exactly one', 'one anchor per comment')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a comment never reaches the agent: the context of the next model call holds the message, not the comment', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const folder = yield* project(['const a = 1'])
      yield* session(
        { home: dirs.home, project: folder.root },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review', project: folder.root })
          const message = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Ship the queue-backed retries') }).pipe(as('sam'))
          yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: 'PEOPLE-ONLY-REMARK about the deadline' }).pipe(as('lee'))
          yield* kernel
            .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'ToolCall', callId: 'call-1', tool: 'fs.read', input: { path: 'src/a.ts' } }] })
            .pipe(as('agent'))
          yield* kernel.invoke(commentsAdd, { thread: thread.id, toolCall: 'call-1', text: 'PEOPLE-ONLY-CALL-REMARK' }).pipe(as('lee'))
          yield* kernel.invoke(commentsAdd, { thread: thread.id, path: 'src/a.ts', line: 1, text: 'PEOPLE-ONLY-LINE-REMARK' }).pipe(as('lee'))

          const prompt = JSON.stringify(yield* kernel.invoke(agentContext, { threadId: thread.id }))
          assert.include(prompt, 'Ship the queue-backed retries', 'the context reads the thread’s messages')
          assert.notInclude(prompt, 'PEOPLE-ONLY-REMARK', 'and never a comment')
          assert.notInclude(prompt, 'PEOPLE-ONLY-CALL-REMARK', 'nor one on a tool call')
          assert.notInclude(prompt, 'PEOPLE-ONLY-LINE-REMARK', 'nor one on a line')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a comment mentioning @name gives that person a mentioned row naming the commenter, never the commenter', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          // Bob becomes a participant the mention resolves to by posting in the thread.
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('I will look later') }).pipe(as('bob'))
          const message = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Use a queue') }).pipe(as('lee'))
          const rows = yield* Queue.unbounded<InboxEvent>()
          yield* kernel.stream(inboxWatch, {}).pipe(
            Stream.runForEach(event => Queue.offer(rows, event)),
            as('bob'),
            Effect.forkScoped,
          )
          assert.strictEqual((yield* Queue.take(rows))._tag, 'Snapshot')

          yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: '@bob is a lock simpler? @lee' }).pipe(as('lee'))
          const mentioned = yield* Effect.gen(function* () {
            for (;;) {
              const event = yield* Queue.take(rows)
              if (event._tag === 'Upserted' && event.item.kind === 'mentioned') return event.item
            }
          })
          assert.deepInclude(mentioned, { thread: thread.id, needsYou: false, title: 'lee mentioned you in a comment' })
          assert.strictEqual(mentioned.participant.id, 'bob')
          assert.include(mentioned.body, 'is a lock simpler?')
          const own = yield* kernel.invoke(inboxList, { status: 'all' }).pipe(as('lee'))
          assert.isFalse(
            own.items.some(item => item.kind === 'mentioned'),
            'the commenter is never told of their own mention',
          )
        }).pipe(Effect.scoped),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a reply gives the discussion’s author and earlier repliers a replied row that opens at it; an @mention there gives only the mention', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          const message = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Use a queue') }).pipe(as('lee'))
          /** Each person's inbox events, in order: the rows a reply lands. */
          const inbox = (id: string) =>
            Effect.gen(function* () {
              const events = yield* Queue.unbounded<InboxEvent>()
              yield* kernel.stream(inboxWatch, {}).pipe(
                Stream.runForEach(event => Queue.offer(events, event)),
                as(id),
                Effect.forkScoped,
              )
              assert.strictEqual((yield* Queue.take(events))._tag, 'Snapshot')

              return (kind: string) =>
                Effect.gen(function* () {
                  for (;;) {
                    const event = yield* Queue.take(events)
                    if (event._tag === 'Upserted' && event.item.kind === kind) return event.item
                  }
                }).pipe(Effect.timeout('3 seconds'))
            })
          const lees = yield* inbox('lee')
          const sams = yield* inbox('sam')

          const opened = yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: 'why not a lock?' }).pipe(as('lee'))
          const reply = yield* kernel
            .invoke(commentsAdd, { thread: thread.id, message: message.id, text: 'a lock blocks the loop', replyTo: opened.id })
            .pipe(as('sam'))
          const replied = yield* lees('replied')
          assert.deepInclude(replied, { thread: thread.id, needsYou: false, title: 'sam replied to your comment', anchor: { kind: 'message', id: message.id } })
          assert.strictEqual(replied.participant.id, 'lee')
          assert.include(replied.body, 'a lock blocks the loop')

          // Bob's reply mentions Lee: Lee gets the mention, never a second row for it; Sam, an earlier replier, gets one.
          yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: '@lee agreed', replyTo: reply.id }).pipe(as('bob'))
          const mentioned = yield* lees('mentioned')
          assert.deepInclude(mentioned, { title: 'bob mentioned you in a comment', anchor: { kind: 'message', id: message.id } })
          assert.deepInclude(yield* sams('replied'), { title: 'bob replied in a discussion you are in', anchor: { kind: 'message', id: message.id } })
          const own = (id: string) => Effect.map(kernel.invoke(inboxList, { status: 'all' }).pipe(as(id)), list => list.items.map(item => item.kind))
          assert.deepStrictEqual(yield* own('lee'), ['mentioned', 'replied'], 'one row per reply: the mention stands for Bob’s')
          assert.deepStrictEqual(yield* own('sam'), ['replied'], 'Sam is never told of his own reply')
          assert.deepStrictEqual(yield* own('bob'), [], 'nor Bob of his')
        }).pipe(Effect.scoped),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('the watch sends the thread’s comments, then all of them again after each change', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          const message = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Plan') }).pipe(as('sam'))
          const other = yield* kernel.invoke(threadsCreate, { title: 'Other' })
          const otherMessage = yield* kernel.invoke(messagesSend, { thread: other.id, parts: text('Elsewhere') }).pipe(as('sam'))

          const seen = yield* Queue.unbounded<ThreadComments>()
          yield* kernel.stream(commentsWatch, { thread: thread.id }).pipe(
            Stream.runForEach(event => Queue.offer(seen, event)),
            Effect.forkScoped,
          )
          assert.lengthOf((yield* Queue.take(seen)).comments, 0, 'first the comments there are')
          yield* kernel.invoke(commentsAdd, { thread: other.id, message: otherMessage.id, text: 'not here' }).pipe(as('lee'))
          const added = yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: 'looks good' }).pipe(as('lee'))
          const afterAdd = yield* Queue.take(seen)
          assert.deepStrictEqual(
            afterAdd.comments.map(comment => comment.text),
            ['looks good'],
            'another thread’s comment never reaches this watch',
          )
          yield* kernel.invoke(commentsResolve, { thread: thread.id, comment: added.id, resolved: true }).pipe(as('sam'))
          assert.isNotNull((yield* Queue.take(seen)).comments[0]?.resolvedAt ?? null)
        }).pipe(Effect.scoped),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

/**
 * Plan 37 C1: a plugin declares what can be commented on, as data (`commentAnchor`). The `card` kind is declared by a test
 * plugin; the built-in kinds are declared the same way by the comments plugin.
 */
/** The cards of the test plugin: the one it knows, and the excerpt and digest its `resolve` answers for it. */
const cards = new Map([['c1', 'ship the retry cap']])

const cardPlugin = (targets = cards) =>
  definePlugin({
    id: 'card-test',
    version: '0.1.0',
    operations: [],
    setup: Effect.succeed(
      commentAnchor({
        kind: 'card',
        plugin: 'card-test',
        label: 'card',
        toAgent: true,
        keyFields: ['source', 'external_id'],
        resolve: (_thread, id) => {
          const title = targets.get(id)
          return Effect.succeed(title === undefined ? undefined : { id, excerpt: `Card ${id}: ${title}`, rev: `card-rev-${id}` })
        },
      }),
    ),
  })

describe('comment anchor kinds', () => {
  it.live('lists only comments matching the metadata field, preserving JSON values', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, plugins: [cardPlugin()] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const { id: thread } = yield* kernel.invoke(threadsCreate, { title: 'Board' })
          const input = { thread, anchor: { kind: 'card', id: 'c1' }, text: 'review' }
          const metadata = { priority: 1, details: { labels: ['bug'] } }
          const first = yield* kernel.invoke(commentsAdd, { ...input, metadata })
          yield* kernel.invoke(commentsAdd, { ...input, metadata: { priority: '1' } })
          yield* kernel.invoke(commentsAdd, input)
          const listed = yield* kernel.invoke(commentsList, { thread, metadata: { priority: 1 } })
          assert.deepStrictEqual(
            listed.comments.map(row => [row.id, row.metadata]),
            [[first.id, metadata]],
          )
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('refuses a repeated declared key and allows the same external id from another source', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, plugins: [cardPlugin()] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const { id: thread } = yield* kernel.invoke(threadsCreate, { title: 'Board' })
          const input = { thread, anchor: { kind: 'card', id: 'c1' }, text: 'import', metadata: { source: 'a', external_id: '42' } }
          yield* kernel.invoke(commentsAdd, input)
          const error = yield* Effect.flip(kernel.invoke(commentsAdd, { ...input, text: 'retry' }))
          assert.strictEqual(error._tag, 'CommentKeyConflict')
          if (error._tag === 'CommentKeyConflict') assert.include(error.hint, 'comments.list')
          yield* kernel.invoke(commentsAdd, { ...input, metadata: { ...input.metadata, source: 'b' } })
          assert.lengthOf((yield* kernel.invoke(commentsList, { thread })).comments, 2)
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a declared kind: the comment quotes what its plugin answers, lists, and resolves; an unknown thing is refused', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const targets = new Map(cards)
      yield* session(
        { home: dirs.home, plugins: [cardPlugin(targets)] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Board' })

          const added = yield* kernel.invoke(commentsAdd, { thread: thread.id, anchor: { kind: 'card', id: 'c1' }, text: 'ship it?' })
          assert.deepInclude(added.anchor, { kind: 'card', id: 'c1', excerpt: 'Card c1: ship the retry cap', rev: 'card-rev-c1' })
          assert.strictEqual(added.anchorState, 'current', 'its owner just answered for it')

          const listed = yield* kernel.invoke(commentsList, { thread: thread.id })
          assert.deepStrictEqual(
            listed.comments.map(comment => comment.id),
            [added.id],
            'the comment is listed with the thread’s comments',
          )
          assert.strictEqual(listed.comments[0]?.anchorState, 'current')
          targets.delete('c1')
          const gone = (yield* kernel.invoke(commentsList, { thread: thread.id })).comments[0]
          assert.strictEqual(gone?.anchorState, 'gone')
          assert.deepStrictEqual(gone?.anchor, added.anchor)

          const resolved = yield* kernel.invoke(commentsResolve, { thread: thread.id, comment: added.id, resolved: true })
          assert.isNumber(resolved.resolvedAt, 'a comment on the kind resolves like any other')

          const unknown = yield* Effect.flip(kernel.invoke(commentsAdd, { thread: thread.id, anchor: { kind: 'card', id: 'c404' }, text: 'x' }))
          assert.strictEqual(unknown._tag, 'CommentAnchorUnknown', 'a card the plugin does not know is refused')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a kind nobody declares is stored and listed with the excerpt the caller gave, or an empty one', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Notes' })

          const quoted = yield* kernel.invoke(commentsAdd, {
            thread: thread.id,
            anchor: { kind: 'note', id: 'n1', excerpt: '  a   note\n  on two lines ' },
            text: 'why this?',
          })
          assert.deepInclude(quoted.anchor, { kind: 'note', id: 'n1', excerpt: 'a note on two lines', rev: '' })
          assert.strictEqual(quoted.anchorState, 'unknown', 'with no digest it cannot be checked: unknown')

          const bare = yield* kernel.invoke(commentsAdd, { thread: thread.id, anchor: { kind: 'note', id: 'n2' }, text: 'and this?' })
          assert.deepInclude(bare.anchor, { kind: 'note', id: 'n2', excerpt: '' })

          const listed = yield* kernel.invoke(commentsList, { thread: thread.id })
          assert.deepStrictEqual(
            listed.comments.map(comment => [comment.anchor.kind, comment.anchor.id]),
            [
              ['note', 'n1'],
              ['note', 'n2'],
            ],
          )
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('comments.anchorKinds lists the built-in kinds with the comments plugin and the test plugin’s card with its plugin', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, plugins: [cardPlugin()] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const kinds = yield* kernel.invoke(commentsAnchorKinds, {})

          assert.deepInclude(kinds, { kind: 'message', plugin: 'comments', label: 'message', toAgent: false })
          assert.deepInclude(kinds, { kind: 'toolCall', plugin: 'comments', label: 'tool call', toAgent: false })
          assert.deepInclude(kinds, { kind: 'diffLine', plugin: 'comments', label: 'line', toAgent: false })
          assert.deepInclude(kinds, { kind: 'card', plugin: 'card-test', label: 'card', toAgent: true, keyFields: ['source', 'external_id'] })

          // The built-in kinds are declared through the same registry: a comment named by kind and id is the one the
          // message input makes.
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Same' })
          const message = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Use a queue' }] })
          const byKind = yield* kernel.invoke(commentsAdd, { thread: thread.id, anchor: { kind: 'message', id: message.id }, text: 'why' })
          const byName = yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: 'why not' })
          assert.deepInclude(byKind.anchor, { kind: 'message', id: message.id, excerpt: 'Use a queue' })
          assert.deepStrictEqual(byKind.anchor, byName.anchor)
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
