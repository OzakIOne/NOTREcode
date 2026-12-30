import type { Page } from '@playwright/test'
import { Effect } from 'effect'

/** The default agent has a named entry in More on phones. A chosen profile keeps its chip. */
export const openComposerAgent = (page: Page) =>
  Effect.promise(async () => {
    const trigger = page.locator('[data-thread-tools]:not([disabled])').first()
    await trigger.waitFor({ state: 'attached' })
    if (await trigger.isVisible()) return trigger.click()
    await page.locator('#composer-more').click()
    await page.locator('[data-more-entry="page:agent"]').click()
  })
