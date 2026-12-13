import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'
import { barRegions, barTriggers, seePopoverContract } from './popover-contract.ts'

/**
 * Owner round 22 (item 2, r22-img1): the status bar's Clients list stayed open on a press anywhere else, because three
 * plugin chips drew their own popover. Every popover now is the kit's (golden rule 15); this walk opens every popover
 * trigger the status bar, the rails and the thread header draw on a thread, and checks a press outside and Escape each
 * close it, Escape giving the focus back to its trigger, so no popover escapes the rule again. The Clients chip needs a
 * remote client (`server-clients.system.test.ts` presses it) and the watchers' chip another person
 * (`invite-collab.system.test.ts`); both run the same `seePopoverContract`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const send = (page: Page, text: string) =>
  Effect.promise(async () => {
    await page.locator('#message-draft').fill(text)
    await page.locator('#message-draft').press('Enter')
  })

describe('web: every bar popover keeps the one contract', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'each status-bar, rail and header popover closes on a press outside and on Escape, which gives the focus back',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(desktop)
          yield* seeVisible(page, '#message-draft', 15_000)
          yield* send(page, 'Walk the popovers.')
          yield* seeText(page, '#messages', 'Done.')
          // The bars fill in as the plugins' UI loads: walk them once the page has settled.
          yield* seeVisible(page, '#thread-search', 15_000)
          yield* Effect.promise(() => page.waitForLoadState('networkidle'))

          const triggers = yield* barTriggers(page, barRegions)
          const names = triggers.map(entry => entry.name)
          assert.isAtLeast(triggers.length, 3, `the bars draw popovers to walk: ${names.join(', ')}`)
          for (const entry of triggers) yield* seePopoverContract({ page, trigger: entry.trigger, name: entry.name })
          yield* paths.shoot(page, 'popovers-r22/desktop-01-walked.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium and a dozen popovers opened twice each.
      120_000,
    )
  })
})
