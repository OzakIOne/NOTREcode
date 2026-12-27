import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { uiHostPlugin } from '@notrecode/runtime-contracts/ui-host'
import { Effect } from 'effect'
import { messagesList } from '../src/contracts.ts'
import { threadsMark } from '../src/facts-contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { MentionRows } from '../src/ui/mention-rows.ts'
import { alice, createThread, database, send } from './harness.ts'

/**
 * `/settle` in the composer marks the thread done (owner ask `ask00052`), through `threads.mark` as the thread list's row
 * menu does: the action is the typed command, so the composer runs the operation and nothing else. It sends no message,
 * so no turn starts and the draft's other text and its attachments stay where they were; on a thread that is done
 * already it answers `done: true` again instead of failing. One word per concept: the row menu says Done, so the
 * command's title says Done, and `/settle` stays its typed name — `/done` finds it through the title.
 */
describe('the composer command that marks a thread done', () => {
  it.effect('is offered as /settle, found by Done, and answers done on a thread that is done already', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, uiHostPlugin()])
      const commands = (yield* kernel.invoke(uiContributions, {})).flatMap(entry => (entry._tag === 'ComposerCommand' ? [entry] : []))
      const settle = commands.find(command => command.slash === 'settle')
      assert.isDefined(settle, 'the composer offers /settle')
      assert.strictEqual(settle?.title, 'Done', 'the row menu says Done, so the command does')
      assert.deepStrictEqual(
        settle?.run,
        { _tag: 'Operation', operation: 'threads.mark', input: { thread: '{threadId}', done: true } },
        'the typed command runs the operation the row menu runs, and no copy of it',
      )
      assert.isTrue(settle?.needsThread, "a new thread's menu leaves it out")

      const rows = (query: string) => MentionRows.commandRows({ query, threadId: 'a-thread', commands, skills: [] })
      assert.deepStrictEqual(
        rows('settle').map(row => [row.handle, row.label, row.group]),
        [['/settle', 'Done', 'Commands']],
      )
      assert.include(
        rows('done').map(row => row.handle),
        '/settle',
        'the interface says Done, so the word Done finds the command too',
      )

      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'hello')
      const marked = { thread: thread.id, pinned: false, done: true, snoozedUntil: null }
      assert.deepStrictEqual(yield* kernel.invoke(threadsMark, { thread: thread.id, done: true }).pipe(withInvocation(alice)), marked)
      // Done already: the same answer again, not an error, as the row menu's own Done leaves it.
      assert.deepStrictEqual(yield* kernel.invoke(threadsMark, { thread: thread.id, done: true }).pipe(withInvocation(alice)), marked)
      // It sent nothing: the thread still holds the one message the person wrote, so no turn had anything to answer.
      const page = yield* kernel.invoke(messagesList, { thread: thread.id }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        page.messages.map(message => [message.author.kind, message.parts]),
        [['human', [{ _tag: 'Text', text: 'hello' }]]],
      )
    }).pipe(Effect.provide(database)),
  )
})
