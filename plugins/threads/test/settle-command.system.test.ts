import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { composerValue, count, fill, openSession, openThreads, platform, press, seeText, type Viewport } from '@notrecode/web-plugin/testing'
import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * `/settle` in a thread's composer marks that thread done (owner ask `ask00052`), as the thread list's row menu does: the
 * typed command runs `threads.mark` and nothing else. It sends no message, so no turn starts, and what the person had
 * not sent yet — the file waiting in the tray — stays where it was. On a thread that is done already it answers the same
 * mark again: the menu stays away, not an error. Typed and taken with the keyboard, at 1280 px and at 390 px.
 */

const menu = '[role="listbox"][aria-label="Mentions and commands"]'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const Messages = Schema.Struct({ messages: Schema.Array(Schema.Unknown) })

/** How many messages the thread holds: a message the command sent would add one, and a turn would answer it. */
const heldMessages = (page: Page, thread: string) =>
  Effect.gen(function* () {
    const server = (yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))) ?? ''
    const token = (yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))) ?? ''
    const answer = yield* invokeOperation({ server, token, operation: 'messages.list', input: { thread } })
    const listed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Messages))(answer)

    return listed.messages.length
  })

/** The row's glyph once the list has read the mark the composer made: its check is what the person sees. */
const rowMarkedDone = (page: Page, thread: string) =>
  Effect.promise(() =>
    page.waitForFunction(
      id => document.querySelector(`#thread-list [data-thread="${id}"] [data-part="row-glyph"]`)?.getAttribute('data-state') === 'done',
      thread,
      { timeout: 30_000 },
    ),
  )

describe('web: the composer command that marks a thread done', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists /settle as Done, marks the thread done without sending anything, keeps the tray, and answers again once done',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-settle-' })
          const notes = path.join(dir, 'notes.md')
          yield* fs.writeFileString(notes, '# Kept\nnot sent yet\n')
          // One scripted answer per viewport: the second page's turn reads the second one.
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Hello.'] }, { text: ['Hello.'] }]))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            // One message of the person, answered: a finished thread, whose row the mark can move.
            yield* fill(page, '#message-draft', 'Hello')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Hello.')
            const thread = new URL(page.url()).searchParams.get('thread') ?? ''
            assert.notStrictEqual(thread, '', 'the address names the thread on screen')

            // A file the person picked and has not sent yet: it waits in the tray, not in the draft.
            const chooser = page.waitForEvent('filechooser')
            yield* Effect.promise(() => page.locator('#attach').click())
            yield* Effect.promise(() => page.locator('[data-mention="command"]', { hasText: '/file' }).click())
            yield* Effect.promise(async () => (await chooser).setFiles(notes))
            yield* seeText(page, '#attachment-tray', 'notes.md')

            // Typed and taken with the keyboard: the row says Done, and `/settle` is what is typed for it.
            yield* fill(page, '#message-draft', '/settle')
            yield* seeText(page, `${menu} [data-active="true"]`, 'Done/settle')
            yield* press(page, '#message-draft', 'Enter')
            yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 10_000 }))
            assert.strictEqual(yield* Effect.promise(() => composerValue(page.locator('#message-draft'))), '', 'the command left the draft')
            yield* seeText(page, '#attachment-tray', 'notes.md')

            // Done already: the same mark again, and the menu stays away instead of drawing a failure.
            yield* fill(page, '#message-draft', '/settle')
            yield* seeText(page, `${menu} [data-active="true"]`, 'Done/settle')
            yield* press(page, '#message-draft', 'Enter')
            yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 10_000 }))
            assert.strictEqual(yield* Effect.promise(() => composerValue(page.locator('#message-draft'))), '', 'the second run left it too')

            // The result the person sees: the row wears Done, in the thread list a wide screen docks and a phone opens.
            yield* openThreads(page, viewport)
            yield* rowMarkedDone(page, thread)
            const glyph = page.locator(`#thread-list [data-thread="${thread}"] [data-part="row-glyph"]`).first()
            assert.strictEqual(yield* Effect.promise(() => glyph.getAttribute('data-mark')), '✓')
            // Two messages: the person's and the model's answer. The command sent nothing, so no turn started either.
            assert.strictEqual(yield* heldMessages(page, thread), 2, 'no message went to the agent')
            assert.strictEqual(yield* count(page, menu, ''), 0, 'the menu came back with no failure in it')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then two viewports of a message, a picked file and two runs of the command.
      120_000,
    )
  })
})
