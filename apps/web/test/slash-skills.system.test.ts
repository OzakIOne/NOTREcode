import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { composerValue, fill, platform, press, runPageCommand, seeText, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * DSH's slash menu, on the composer card: a draft that starts with `/` (or the card's `+`) lists This thread, Commands and
 * MCP servers (the `ComposerCommand`s plugins contribute) and the installation's skills (`skills.list`). A command runs; a
 * skill pick writes `@skill:<name> `, which loads the skill into the turn (`plugins/agent-loop/test/slash-skill.test.ts`).
 * Where the list sits on the card, and the browser's file picker, are `menu-boxes.system.test.ts`'s.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'desktop', width: 520, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const menu = '[role="listbox"][aria-label="Mentions and commands"]'

/** The section heads the open menu draws, in order. */
const heads = (page: import('@playwright/test').Page) =>
  Effect.promise(() => page.locator(`${menu} > p`).evaluateAll(found => found.map(head => head.textContent ?? '')))

describe('web: the slash menu', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "lists the skills a typed `/` names, DSH's sections in a thread, runs a command, and opens from the `+` with a filter",
      () =>
        Effect.gen(function* () {
          const { open, invoke, home, pageErrors, paths } = yield* openLiveSession(JSON.stringify([{ text: ['Hello.'] }]))
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const folder = path.join(home, 'skills', 'release-notes')
          yield* fs.makeDirectory(folder, { recursive: true })
          yield* fs.writeFileString(path.join(folder, 'SKILL.md'), '---\nname: release-notes\ndescription: Write release notes by area.\n---\nGroup by area.\n')
          const project = path.join(home, 'picked')
          const local = path.join(project, '.agents', 'skills', 'picked-only')
          yield* fs.makeDirectory(local, { recursive: true })
          yield* fs.writeFileString(path.join(local, 'SKILL.md'), '---\nname: picked-only\ndescription: In the selected folder.\n---\nReview.\n')
          yield* invoke('projects.add', { path: project })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            if (viewport.width === 1280) {
              yield* Effect.promise(() => page.locator('[data-part="start-bar-row"] [data-project-chip]').click())
              yield* Effect.promise(() => page.locator(`[data-folder-option="pick:${project}"]`).click())
              yield* Effect.promise(() => page.locator(`[data-project-chip="${project}"]`).waitFor())
              for (const prefix of ['/', '@']) {
                yield* fill(page, '#message-draft', `${prefix}picked`)
                yield* seeText(page, menu, 'picked-only')
              }
            }
            for (const prefix of ['/', '@']) {
              yield* fill(page, '#message-draft', `${prefix}meg`)
              yield* seeText(page, `${menu} [data-active="true"]`, 'megacook')
              yield* Effect.promise(() => page.locator(`${menu}[aria-busy="false"]`).waitFor({ timeout: 10_000 }))
              yield* paths.shoot(page, `skills-in-menus/${prefix === '/' ? 'slash' : 'at'}-${viewport.width}.png`)
            }
            if (viewport.width === 520) {
              yield* Effect.promise(() => page.close())
              continue
            }
            yield* fill(page, '#message-draft', '/rel')
            yield* seeText(page, menu, 'release-notes')
            yield* seeText(page, menu, 'Write release notes by area.')
            yield* paths.shoot(page, `web-thread-ux/slash-menu-${viewport.name}.png`)
            yield* press(page, '#message-draft', 'Enter')
            yield* Effect.promise(() =>
              page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('#message-draft')?.value === '@skill:release-notes ', null, {
                timeout: 5_000,
              }),
            )
            yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 5_000 }))

            // The `+` menu opens with its filter focused: the arrows move, and typing narrows the rows to the ones it names.
            yield* fill(page, '#message-draft', '')
            yield* Effect.promise(() => page.locator('[data-context-island="plus"] button').click())
            yield* seeText(page, `${menu} [data-active="true"]`, 'File/file')
            yield* Effect.promise(() => page.keyboard.press(viewport.touch ? 'ArrowUp' : 'ArrowDown'))
            yield* seeText(page, `${menu} [data-active="true"]`, 'Model/model')
            yield* Effect.promise(() => page.keyboard.type('release'))
            // The shipped skills whose description speaks of a release stay below it, so the first row is the claim.
            yield* seeText(page, `${menu} [data-active="true"]`, 'release-notes')
            yield* Effect.promise(() => page.locator(`${menu} [data-mention]`, { hasText: '/file' }).waitFor({ state: 'detached', timeout: 5_000 }))
            yield* paths.shoot(page, `web-thread-ux/plus-menu-filtered-${viewport.name}.png`)
            yield* Effect.promise(() => page.keyboard.press('Enter'))
            yield* Effect.promise(() =>
              page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('#message-draft')?.value === '@skill:release-notes ', null, {
                timeout: 5_000,
              }),
            )
            yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 5_000 }))
            yield* runPageCommand({ page, command: 'page.panel.open', input: { kind: 'skills' } })
            yield* seeText(page, '#skills-panel', 'megacook')
            yield* paths.shoot(page, `skills-in-menus/panel-${viewport.width}.png`)
            yield* Effect.promise(() => page.close())
          }

          // In a thread: DSH's sections, the commands plugins contribute, and a command that runs instead of inserting.
          const page = yield* open(viewports[0] ?? { name: 'desktop', width: 1280, height: 800 })
          yield* fill(page, '#message-draft', 'Hello')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Hello.')
          yield* fill(page, '#message-draft', '/')
          yield* seeText(page, menu, 'Ask a side question/btw')
          assert.deepStrictEqual(yield* heads(page), ['This thread', 'Commands', 'MCP servers', 'Skills'])
          for (const handle of ['/file', '/plan', '/compact', '/model', '/archive', '/diffs', '/mcp-servers']) yield* seeText(page, menu, handle)
          yield* paths.shoot(page, 'web-thread-ux/slash-commands-desktop.png')
          yield* fill(page, '#message-draft', '/plan')
          yield* seeText(page, `${menu} [data-active="true"]`, 'Only reads/plan')
          yield* press(page, '#message-draft', 'Enter')
          // `/plan` ran agent.mode: the draft is empty again and the row shows the Plan chip.
          yield* Effect.promise(() => page.locator('[data-context-island="plan"] [data-mode="plan"]').waitFor({ timeout: 10_000 }))
          assert.strictEqual(yield* Effect.promise(() => composerValue(page.locator('#message-draft'))), '')

          // The `+` opens the same menu for no draft.
          yield* Effect.promise(() => page.locator('[data-context-island="plus"] button').click())
          yield* seeText(page, menu, 'File/file')
          yield* paths.shoot(page, 'web-thread-ux/plus-menu-desktop.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
