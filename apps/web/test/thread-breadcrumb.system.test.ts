import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { notreCli, openSession, platform, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * The thread header's breadcrumb on a sub-thread, in the real app at 1280 and 390 px (owner 2026-12-12): the family list
 * opens under its crumb on its first open too (it landed at the top of a phone's screen until a second open).
 *
 * Screenshots under `apps/web/artifacts/thread-breadcrumb/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const idOf = (answer: string) => /"id":\s*"([^"]+)"/.exec(answer)?.[1] ?? ''

describe('web: the thread breadcrumb', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "a sub-thread's and a root's family list open under their crumb on the first open",
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const shots = path.resolve(import.meta.dirname, '..', 'artifacts', 'thread-breadcrumb')
          yield* fs.makeDirectory(shots, { recursive: true })
          const { open, home } = yield* openSession(JSON.stringify([]))
          const run = (operation: string, json: string) => notreCli(home, ['ops', 'run', operation, json])
          const parent = idOf(yield* run('threads.create', JSON.stringify({ title: 'Port the settings page' })))
          yield* run('messages.send', JSON.stringify({ thread: parent, parts: [{ _tag: 'Text', text: 'Split this into three parts.' }] }))
          const children = yield* Effect.forEach(['Read the old page', 'Write the new one', 'Check the phone layout'], title =>
            Effect.gen(function* () {
              const child = idOf(yield* run('threads.create', JSON.stringify({ title })))
              yield* run('messages.send', JSON.stringify({ thread: child, parts: [{ _tag: 'Text', text: title }] }))
              yield* run('threads.link', JSON.stringify({ threadId: child, parentId: parent, kind: 'delegation', seq: 1 }))

              return child
            }),
          )
          // A sub-thread (its siblings listed) and a root (its sub-threads listed): each list's first open.
          for (const [viewport, at] of viewports.flatMap(viewport => [[viewport, children[1] ?? ''] as const, [viewport, parent] as const])) {
            const page = yield* open(viewport)
            yield* Effect.promise(() => page.goto(`${new URL(page.url()).origin}/?thread=${at}`))
            yield* seeVisible(page, '#thread-breadcrumb-trigger', 30_000)
            yield* Effect.promise(() => page.locator('#thread-breadcrumb-trigger').click())
            yield* Effect.promise(() => page.locator('[data-breadcrumb-row]').first().waitFor({ state: 'visible', timeout: 10_000 }))
            // The list settles under its crumb (a reposition after the family's fresh read included); one that stays at the
            // top of the screen never does, and the wait fails.
            yield* Effect.promise(() =>
              page.waitForFunction(
                () => {
                  const trigger = document.querySelector('#thread-breadcrumb-trigger')?.getBoundingClientRect()
                  const row = document.querySelector('[data-breadcrumb-row]')?.getBoundingClientRect()
                  return trigger !== undefined && row !== undefined && row.top >= trigger.bottom - 1
                },
                undefined,
                { timeout: 5_000 },
              ),
            )
            const box = yield* Effect.promise(() =>
              page.evaluate(() => {
                const trigger = document.querySelector('#thread-breadcrumb-trigger')?.getBoundingClientRect()
                const row = document.querySelector('[data-breadcrumb-row]')?.getBoundingClientRect()
                return { triggerBottom: trigger?.bottom ?? -1, rowTop: row?.top ?? -1 }
              }),
            )
            assert.isAbove(box.rowTop, box.triggerBottom - 1, `the list opens under its crumb at ${viewport.name}: ${JSON.stringify(box)}`)
            assert.isBelow(box.rowTop - box.triggerBottom, 120, `the list hangs from its crumb at ${viewport.name}: ${JSON.stringify(box)}`)
            if (process.env.NOTRECODE_SCREENSHOTS === '1')
              yield* Effect.promise(() => page.screenshot({ path: path.join(shots, `${viewport.name}-${at === parent ? 'root' : 'child'}-family-open.png`) }))
          }
        }),
      180_000,
    )
  })
})
