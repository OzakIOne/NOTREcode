import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { ShellModel } from '../src/web/shell/shell-model.ts'
import { ShellRead } from '../src/web/shell/shell-read.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { bootModel, bootShell, commandMessages, shellUpdate } from './fixtures/shell-root.ts'
// @vitest-environment happy-dom

/**
 * VISION §2.15: every empty view offers one next action. Each view's own action lives in its component and is clicked
 * by its own test (`usage.effect.test.ts`, `plugins.effect.test.ts`, `traces.effect.test.ts`, `plugins/budgets/test/budgets-ui.effect.test.ts`,
 * `plugins/backlog/test/board-ui.effect.test.ts`, `thread-list.effect.test.ts`); this proves the shell's half: the root draws each view's
 * host, and the event the view emits reaches the branch that acts on it.
 */

const shell = shellUpdate()

/** The page with a thread shown in its focused tab, so a "Start a thread" has a tab to take to the new-thread page. */
const onThread = (model: ShellModel) =>
  commandMessages('thread.open', model, { threadId: 't1', title: 'One' }).reduce((current, message) => shell.update(current, message).model, model)

/** The thread the focused tab shows: `''` is the new-thread page. */
const shown = (model: ShellModel) => ShellRead.currentThread(model)?.threadView.threadId

describe('web: every empty view offers one next action, and the shell answers it', () => {
  it.effect('the thread list: the root draws its host, and its Start a thread opens the new-thread page', () =>
    Effect.gen(function* () {
      const page = yield* bootShell()
      yield* appeared(page.element, '#thread-list-island[data-threads-panel]')
      const before = onThread(bootModel())
      assert.strictEqual(shown(before), 't1')
      // Its Start a thread is `page.thread.new` (`thread-list.effect.test.ts`): the command a palette row runs.
      const next = commandMessages('thread.new', before, {}).reduce((current, message) => shell.update(current, message).model, before)
      assert.strictEqual(shown(next), '', 'the focused tab shows the new-thread page')
    }).pipe(Effect.scoped),
  )
})
