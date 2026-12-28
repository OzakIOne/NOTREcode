import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { fill, liveTimeout, openFolds, openLiveSession, platform, press, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

const artifacts = `${import.meta.dirname}/../artifacts`

/**
 * t3code's projects (owner round 12, item 15): Add project browses the server's folders by typed path, the folder joins
 * the thread list as a project with its own `+`, and a thread started there runs in it — the scripted turn reads a file
 * only that folder holds. The new-thread page's folder chip shows where a thread will run and picks another.
 * Screenshots under `plugins/threads/artifacts/project-picker/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const turns = [{ toolCalls: [{ id: 'c1', name: 'fs_read', params: { path: 'ACME.md' } }] }, { text: ['Read the acme notes.'] }]

/** The picker is placed once the kit wrote its anchor's size on the positioner. */
const placed = (mode: string) => {
  const popup = document.querySelector(`[data-project-picker="${mode}"]`)
  return popup instanceof HTMLElement && popup.parentElement !== null && popup.parentElement.style.getPropertyValue('--anchor-width') !== ''
}

describe('web: start a thread in any folder', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'adds a folder through the picker, starts a thread in it from its project, and the thread works there',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          // The server's home: a scratch one, so the browser only ever lists folders this test made.
          const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'project-picker-home-' }))
          const project = path.join(home, 'dev', 'acme-app')
          yield* fs.makeDirectory(path.join(project, '.git'), { recursive: true })
          yield* fs.makeDirectory(path.join(home, 'dev', 'acme-docs'), { recursive: true })
          yield* fs.makeDirectory(path.join(home, 'dev', 'notes'), { recursive: true })
          yield* fs.writeFileString(path.join(project, 'ACME.md'), 'acme only lives here\n')
          // The server's own project, which holds no ACME.md: a read that finds it ran in the thread's folder.
          const server = path.join(home, 'server-root')
          yield* fs.makeDirectory(server, { recursive: true })
          const session = yield* openLiveSession(JSON.stringify(turns), { artifacts, devArgs: ['--project', server], env: { HOME: home } })
          const page = yield* session.open(desktop)

          // A server with a project opens its sidebar on Version control: `?view=threads` names the thread list.
          yield* Effect.promise(() => page.goto(new URL('/?view=threads', page.url()).href))
          yield* seeVisible(page, '#thread-filters', 15_000)
          // Add project is the head's folder-plus (owner 2026-12-19): a typed path lists its folders, Enter opens the one
          // the name matches, Enter again adds it.
          yield* Effect.promise(() => page.locator('#add-project-trigger').click())
          yield* Effect.promise(() => page.locator('[data-host-option="host:"]').click())
          yield* Effect.promise(() => page.waitForFunction(placed, 'choose', { timeout: 10_000 }))
          yield* fill(page, '[data-project-picker="choose"] input', '~/dev/')
          yield* seeVisible(page, `[data-folder-option="open:${project}"]`, 10_000)
          yield* session.paths.shoot(page, 'project-picker/add-project-desktop.png')
          yield* fill(page, '[data-project-picker="choose"] input', '~/dev/acme-a')
          yield* seeVisible(page, `[data-folder-option="open:${project}"]`, 10_000)
          yield* press(page, '[data-project-picker="choose"] input', 'Enter')
          yield* seeText(page, '[data-project-picker="choose"]', 'Use ~/dev/acme-app')
          yield* press(page, '[data-project-picker="choose"] input', 'Enter')

          yield* seeVisible(page, `[data-part="start-bar-row"] [data-project-chip="${project}"]`, 10_000)
          assert.include(JSON.stringify(yield* session.invoke('projects.list', {})), project)
          yield* session.paths.shoot(page, 'project-picker/new-thread-in-project-desktop.png')

          // The chip lists no folder (a plain chat), the recent projects and the server's own folder as one of them.
          yield* Effect.promise(() => page.locator(`[data-part="start-bar-row"] [data-project-chip="${project}"]`).click())
          yield* Effect.promise(() => page.waitForFunction(placed, 'choose', { timeout: 10_000 }))
          yield* seeVisible(page, `[data-folder-option="pick:${project}"]`, 10_000)
          yield* seeVisible(page, '[data-folder-option="none"]', 10_000)
          yield* seeVisible(page, `[data-folder-option="pick:${server}"]`, 10_000)
          yield* session.paths.shoot(page, 'project-picker/folder-chip-desktop.png')
          yield* Effect.promise(() => page.keyboard.press('Escape'))

          yield* fill(page, '#message-draft', 'Read the acme notes')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Read the acme notes.')
          yield* openFolds(page)
          yield* Effect.promise(() => page.locator('[data-part="tool-head"]').first().click())
          // The read resolved against the thread's folder: the file exists nowhere else.
          yield* seeText(page, '[data-tool-body="fs.read"]', 'acme only lives here')
          const listed = JSON.stringify(yield* session.invoke('threads.list', {}))
          assert.include(listed, project, 'threads.list records the thread in the folder')
          assert.deepStrictEqual(session.pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )

    it.effect(
      'on a phone the folder chip opens a sheet with the recent projects, and a tap picks one',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'project-picker-phone-' }))
          const project = path.join(home, 'dev', 'acme-app')
          yield* fs.makeDirectory(project, { recursive: true })
          const session = yield* openLiveSession(JSON.stringify([{ text: ['Hi.'] }]), { artifacts, env: { HOME: home } })
          yield* session.invoke('projects.add', { path: project })
          const page = yield* session.open(phone)
          yield* Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor({ timeout: 15_000 }))
          // A phone keeps the folder chip in the start bar under the composer; it opens the picker as a sheet.
          yield* Effect.promise(() => page.locator('[data-part="start-bar-row"] [data-project-chip]').tap())
          yield* seeVisible(page, `[data-folder-option="pick:${project}"]`, 10_000)
          yield* session.paths.shoot(page, 'project-picker/folder-chip-phone.png')
          yield* Effect.promise(() => page.locator(`[data-folder-option="pick:${project}"]`).tap())
          yield* seeText(page, '[data-part="start-bar-row"] [data-project-chip]', 'acme-app')
          assert.deepStrictEqual(session.pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
