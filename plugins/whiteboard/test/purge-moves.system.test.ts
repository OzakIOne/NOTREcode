import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path, Schema } from 'effect'
import { desktop, listOption, liveTimeout, openRowMenu, openSession, openThreads, phone, platform, seeText, seeVisible } from '@notrecode/web-plugin/testing'

/**
 * The delete dialog of an archived thread names the board that stays in it and moves to the installation with the thread's
 * values gone (`^pgwbprg4`). The thread and the board are invented here. Screenshots of the dialog land under
 * `plugins/whiteboard/artifacts/` with `NOTRECODE_SCREENSHOTS=1`, as `board-purge-<viewport>-01-dialog.png`.
 */

const Created = Schema.Struct({ id: Schema.String })

const threadTitle = 'Plan the orchard move'
const boardTitle = 'Irrigation pipeline'

describe('web: purging a thread that holds a board', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'names the board in the dialog, which says it moves to the installation, on the desktop and the phone',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const { paths, invoke, openAt, pageErrors } = yield* openSession('[]', {
            artifacts: path.resolve(import.meta.dirname, '..', 'artifacts'),
          })
          yield* invoke('plugins.enable', { id: 'whiteboard' })
          yield* invoke('plugins.enable', { id: 'shared-panels' })
          const thread = yield* Effect.flatMap(invoke('threads.create', { title: threadTitle }), Schema.decodeUnknownEffect(Created))
          yield* invoke('whiteboard.create', {
            title: boardTitle,
            thread: thread.id,
            shapes: [{ kind: 'rectangle', id: 'start', text: 'Intake' }],
          })
          yield* invoke('threads.archive', { thread: thread.id })

          // Both dialogs are drawn and pictured first; the assertions run after, so a run on the base code keeps both pictures.
          const asked: Array<{ readonly name: string; readonly text: string }> = []
          for (const viewport of [desktop, phone]) {
            const page: Page = yield* openAt(viewport, '/')
            if (viewport === phone) yield* openThreads(page, phone)
            yield* listOption(page, 'filter:archived')
            yield* seeText(page, '#threads [data-thread]', threadTitle)
            yield* openRowMenu(page, page.locator('#threads [data-thread]').filter({ hasText: threadTitle }).first())
            yield* Effect.promise(() => page.getByRole('menuitem', { name: 'Purge…', exact: true }).click())
            yield* seeVisible(page, '#page-dialog')
            yield* paths.shoot(page, `board-purge-${viewport.name}-01-dialog.png`)
            asked.push({ name: viewport.name, text: yield* Effect.promise(() => page.locator('#page-dialog').innerText()) })

            yield* Effect.promise(() => page.locator('#page-dialog-cancel').click())
            yield* Effect.promise(() => page.locator('#page-dialog').waitFor({ state: 'detached', timeout: 5_000 }))
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
          }
          for (const dialog of asked) {
            assert.include(dialog.text, boardTitle, `${dialog.name}: the dialog names the board that stays`)
            assert.match(dialog.text, /moves to the installation/u, `${dialog.name}: the dialog says the board moves to the installation`)
          }
        }),
      liveTimeout,
    )
  })
})
