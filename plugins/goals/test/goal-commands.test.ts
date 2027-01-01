import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { goalCommands, goalCreateCommand, goalCreateEvent, goalCreatePageCommand } from '../src/ui-metadata.ts'

/**
 * Creating a goal without the Goals panel (owner, 2026-12-20): `/goal` is the composer's way in, and it opens the thread's
 * own goal row, because a composer command carries no typed objective while `goals.create` needs one.
 */

describe('the goal commands of the composer', () => {
  it.effect('/goal sits beside pause, resume and complete in the thread section', () =>
    Effect.sync(() => {
      assert.strictEqual(goalCreateCommand._tag, 'ComposerCommand')
      assert.strictEqual(goalCreateCommand.plugin, 'goals')
      assert.strictEqual(goalCreateCommand.slash, 'goal')
      assert.strictEqual(goalCreateCommand.section, 'thread')
      assert.isTrue(goalCreateCommand.needsThread)
      // It opens the row that creates the goal, and creates nothing on its own.
      assert.deepStrictEqual(goalCreateCommand.run, { _tag: 'Page', command: 'page.goals.create', input: {} })
      assert.strictEqual(goalCommands.length, 3)
    }),
  )

  it.effect("the page command behind it tells the open thread's row to open its field, and takes no input", () =>
    Effect.sync(() => {
      assert.strictEqual(goalCreatePageCommand._tag, 'PageCommand')
      assert.strictEqual(goalCreatePageCommand.id, 'page.goals.create')
      assert.strictEqual(goalCreatePageCommand.plugin, 'goals')
      assert.strictEqual(goalCreatePageCommand.authority, 'human')
      assert.isTrue(goalCreatePageCommand.needsThread)
      assert.deepStrictEqual(goalCreatePageCommand.run, { _tag: 'PageEvent', event: goalCreateEvent, input: { threadId: '{threadId}' } })
      assert.strictEqual(goalCreateEvent, 'notre:goal-create')
    }),
  )
})
