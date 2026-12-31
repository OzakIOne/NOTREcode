import { assert } from '@effect/vitest'
import { invokeOperation, jj } from '@notrecode/kernel-test/child'
import { ownedByTestAuthor } from '@notrecode/kernel-test/ready-folder'
import { openThreads, phone, seeAttached, seeVisible } from '@notrecode/web-testing'
import type { Page } from '@playwright/test'
import { Cause, Effect, Exit, FileSystem, Path, type Schema } from 'effect'

/** What the files that measure drawn boxes in a real browser share: the server's door, a control's box and a thumb's target. */

/** The dev server's door, as the page's own connection calls it. */
export const door = (page: Page) =>
  Effect.gen(function* () {
    const meta = (name: string) => Effect.promise(() => page.locator(`meta[name="${name}"]`).getAttribute('content'))
    const server = (yield* meta('notrecode-server')) ?? ''
    const token = (yield* meta('notrecode-token')) ?? ''

    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

/** A scratch JJ project with `main` on its base and an empty working copy above it. */
export const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-boxes-' })
  // A thread workspace defaults to the sibling `<project>-threads`, outside this scoped directory.
  yield* Effect.addFinalizer(() => fs.remove(`${project}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
  yield* jj({ args: ['git', 'init'], cwd: project })
  yield* ownedByTestAuthor(path.join(project, '.git', 'config'))
  yield* fs.writeFileString(path.join(project, 'README.md'), 'base\n')
  yield* jj({ args: ['describe', '-m', 'base'], cwd: project })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project })
  yield* jj({ args: ['new'], cwd: project })

  return project
})

/** Clicks the first of `selector`'s elements. */
export const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

/** The thread the page shows. */
export const openThreadId = (page: Page) =>
  Effect.promise(() => page.locator('[data-thread-panel]:visible').first().getAttribute('data-thread-panel')).pipe(Effect.map(id => id ?? ''))

/** Waits for the first of `selector`'s elements to be drawn: a cold dev server compiles a panel on its first open. */
export const seeFirst = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ timeout: 30_000 }))

/**
 * The first element of `selector`, drawn and measured. A list replaces a row's element when its state moves (a run that just
 * ended), so one replaced between the wait and the measure is waited for and measured again, a few times at most.
 */
export const boxOf = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* seeFirst(page, selector).pipe(
      Effect.andThen(Effect.promise(() => page.locator(selector).first().boundingBox())),
      Effect.repeat({ until: measured => measured !== null, times: 5 }),
    )

    return box ?? (yield* Effect.die(new Error(`${selector} has no box`)))
  })

/** Every element of `selector` is at least 44 px high (half a pixel of rounding), and there are at least `least` of them. */
export const areTouchTargets = (page: Page, selector: string, least = 1) =>
  Effect.gen(function* () {
    yield* seeFirst(page, selector)
    const heights = yield* Effect.promise(() => page.locator(selector).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
    assert.isAtLeast(heights.length, least, `${selector} is drawn`)
    for (const height of heights) assert.isAtLeast(height, 43.5, `${selector} is a 44 px target on a phone`)
  })

/** An icon button, whose width is a target too. */
export const isSquareTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    yield* areTouchTargets(page, selector)
    assert.isAtLeast((yield* boxOf(page, selector)).width, 43.5, `${selector} is 44 px wide on a phone`)
  })

/** Checks every named claim, also after one failed, so a red run names each box that broke and not only the first. */
export const everyClaim = <E, R>(claims: Readonly<Record<string, Effect.Effect<unknown, E, R>>>) =>
  Effect.gen(function* () {
    const broken: Array<string> = []
    for (const [name, claim] of Object.entries(claims)) {
      const exit = yield* Effect.exit(claim)
      if (Exit.isFailure(exit)) broken.push(`${name}: ${Cause.pretty(exit.cause).split('\n')[0]}`)
    }
    assert.deepStrictEqual(broken, [], 'every claim holds')
  })

/** Opens a thread from the phone's Threads list. */
export const openOnPhone = (page: Page, thread: string) =>
  Effect.andThen(openThreads(page, phone), clickOn(page, `#threads li[data-thread="${thread}"] button`))

/** The first element of `selector` is at least 44 px high; `what` names it when it is not. */
export const isTouchTarget = (page: Page, selector: string, what: string) =>
  Effect.gen(function* () {
    yield* seeVisible(page, selector)
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isAtLeast(Math.round(box?.height ?? 0), 44, `${what} is a 44 px target on a phone`)
  })

/** Opens a thread by its address and waits for the page to connect again. */
export const showThread = (page: Page, thread: string) =>
  Effect.gen(function* () {
    const here = yield* Effect.sync(() => page.url())
    yield* Effect.promise(() => page.goto(`${here.split('?')[0] ?? here}?thread=${encodeURIComponent(thread)}`))
    yield* seeAttached(page, '#connection[data-status="connected"]')
  })
