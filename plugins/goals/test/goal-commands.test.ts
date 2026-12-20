import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { goalCommands, goalCreateCommand, goalCreateEvent, goalCreatePageCommand } from '../src/ui-metadata.ts'

/**
 * Creating a goal without the Goals panel (owner, 2026-12-20): `/goal` is the composer's way in, and it opens the thread's
 * own goal row, because a composer command carries no typed objective while `goals.create` needs one.
 */

const composer = goalCreateCommand
const page = goalCreatePageCommand

describe('the goal commands of the composer', () => {
  it.effect('/goal sits beside pause, resume and complete in the thread section', () =>
    Effect.sync(() => {
      assert.strictEqual(composer._tag, 'ComposerCommand')
      assert.strictEqual(composer.plugin, 'goals')
      assert.strictEqual(composer.slash, 'goal')
      assert.strictEqual(composer.section, 'thread')
      assert.isTrue(composer.needsThread)
      // It opens the row that creates the goal, and creates nothing on its own.
      assert.deepStrictEqual(composer.run, { _tag: 'Page', command: 'page.goals.create', input: {} })
      assert.strictEqual(goalCommands.length, 3)
    }),
  )

  it.effect("the page command behind it tells the open thread's row to open its field, and takes no input", () =>
    Effect.sync(() => {
      assert.strictEqual(page._tag, 'PageCommand')
      assert.strictEqual(page.id, 'page.goals.create')
      assert.strictEqual(page.plugin, 'goals')
      assert.strictEqual(page.authority, 'human')
      assert.isTrue(page.needsThread)
      assert.deepStrictEqual(page.run, { _tag: 'PageEvent', event: goalCreateEvent, input: { threadId: '{threadId}' } })
      assert.strictEqual(goalCreateEvent, 'notre:goal-create')
    }),
  )
})
