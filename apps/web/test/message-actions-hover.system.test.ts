import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText } from './dev-session.ts'

/**
 * Owner 2026-12-12: since the timeline took dshfiles' rhythm, an earlier message's actions (time, Copy, ⋯) hang in a
 * zero-height row; centred on that row, they rose half over the bubble. dshfiles hangs them 6 px under the bubble at its
 * trailing edge (MessageItem.module.css). Screenshots under `apps/web/artifacts/message-actions/` with
 * `MAOCODE_SCREENSHOTS=1`.
 */

const script = JSON.stringify([{ match: 'First question', text: ['First answer.'] }])

/** The first message's bubble and its actions row's buttons, as drawn while the message is hovered. */
const measure = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const turn = document.querySelector<HTMLElement>('#messages [data-turn="user"]')
      const bubble = turn?.firstElementChild?.getBoundingClientRect()
      const buttons = [...(turn?.querySelectorAll<HTMLElement>('[data-part="message-actions"] > *') ?? [])].map(element => element.getBoundingClientRect())
      return { bubbleBottom: bubble?.bottom ?? 0, bubbleRight: bubble?.right ?? 0, tops: buttons.map(box => box.top), rights: buttons.map(box => box.right) }
    }),
  )

describe('web: a message’s hover actions sit under its bubble', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a person’s message’s time, Copy and ⋯ show below its bubble at its trailing edge, never over it',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          yield* (yield* FileSystem.FileSystem).makeDirectory(path.join(project, 'artifacts', 'message-actions'), { recursive: true })
          const { open, paths } = yield* openSession(script, { devArgs: ['--project', project] })
          const page = yield* open({ name: 'desktop', width: 1280, height: 900 })
          // A person's message is never the last answer, so its row only shows on hover.
          yield* fill(page, '#message-draft', 'First question')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'First answer.')
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          yield* Effect.promise(() => page.locator('#messages [data-turn="user"]').first().hover())
          yield* Effect.promise(() => page.waitForTimeout(300))
          const drawn = yield* measure(page)
          yield* paths.shoot(page, 'message-actions/desktop-hover.png')
          assert.isAbove(drawn.tops.length, 0, 'the row has its buttons')
          for (const top of drawn.tops) assert.isAtLeast(top, drawn.bubbleBottom + 2, 'no button rises over the bubble')
          for (const right of drawn.rights) assert.isAtMost(right, drawn.bubbleRight + 1, 'the row stays at the bubble’s trailing edge')
        }),
      120_000,
    )
  })
})
