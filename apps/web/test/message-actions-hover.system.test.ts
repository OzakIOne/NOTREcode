import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText } from '@notrecode/web-testing'

/**
 * Owner 2026-12-12: since the timeline took dshfiles' rhythm, an earlier message's actions (time, Comment, Copy) hang in
 * a zero-height row; centred on that row, they rose half over the bubble. dshfiles hangs them 6 px under the bubble at its
 * trailing edge (MessageItem.module.css). Pictures: docs/research/artifacts/message-actions-2026-12-12/.
 */

const script = JSON.stringify([
  { text: ['First answer.'] },
  { text: ['Looking at it.'], toolCalls: [{ name: 'demo_write', params: { text: 'note' } }] },
  { text: ['Done.'] },
])

/**
 * An agent's message the turn goes on after (its tool row below), and its action buttons and the next block, as drawn
 * while the message is hovered. Owner 2026-12-12: such a row hung at the far right over the next block (a subagent card).
 */
const measureAgent = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const turn = [...document.querySelectorAll<HTMLElement>('#messages [data-turn="agent"]')].find(each => each.textContent?.includes('Looking at it.'))
      const next = turn?.nextElementSibling?.getBoundingClientRect()
      const words = turn?.firstElementChild?.getBoundingClientRect()
      const buttons = [...(turn?.querySelectorAll<HTMLElement>('[data-part="message-actions"] > *') ?? [])].map(element => element.getBoundingClientRect())
      return {
        nextTag: turn?.nextElementSibling?.getAttribute('data-turn') ?? turn?.nextElementSibling?.tagName ?? null,
        nextTop: next?.top ?? 0,
        wordsBottom: words?.bottom ?? 0,
        wordsLeft: words?.left ?? 0,
        tops: buttons.map(box => box.top),
        bottoms: buttons.map(box => box.bottom),
        lefts: buttons.map(box => box.left),
      }
    }),
  )

/** The person's message's bubble and its action buttons, as drawn while the message is hovered. */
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
      'a person’s message’s time, Comment and Copy show below its bubble, and an agent’s stay under its words, never over the next block',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const { open } = yield* openSession(script, { devArgs: ['--project', project] })
          const viewport = { name: 'desktop', width: 1280, height: 900 } as const
          // A lander's first page load waits on a cold compile of the web app; the second finds it built.
          const page = yield* open(viewport).pipe(Effect.catchDefect(() => open(viewport)))
          // A person's message is never the last answer, so its row only shows on hover.
          yield* fill(page, '#message-draft', 'First question')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'First answer.')
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          yield* Effect.promise(() => page.locator('#messages [data-turn="user"]').first().hover())
          yield* Effect.promise(() => page.waitForTimeout(300))
          const drawn = yield* measure(page)
          assert.isAbove(drawn.tops.length, 0, 'the row has its buttons')
          for (const top of drawn.tops) assert.isAtLeast(top, drawn.bubbleBottom + 2, 'no button rises over the bubble')
          for (const right of drawn.rights) assert.isAtMost(right, drawn.bubbleRight + 1, 'the row stays at the bubble’s trailing edge')

          // An agent's message followed by its tool row: the row sits on its own line under the words, at their leading edge.
          yield* fill(page, '#message-draft', 'Second question')
          yield* press(page, '#message-draft', 'Enter')
          yield* Effect.promise(() => page.locator('#approve').click({ timeout: 45_000 }))
          yield* seeText(page, '#messages', 'Done.')
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          // The finished turn folds its work away: open it to reach the message before the tool row.
          yield* Effect.promise(() => page.locator('[data-part="fold"][aria-expanded="false"]').last().click())
          yield* Effect.promise(() => page.locator('#messages [data-turn="agent"]', { hasText: 'Looking at it.' }).first().hover())
          yield* Effect.promise(() => page.waitForTimeout(300))
          const agent = yield* measureAgent(page)
          assert.isAbove(agent.tops.length, 0, 'the agent row has its buttons')
          assert.notStrictEqual(agent.nextTag, 'user', 'the next block is the turn going on, not a person’s message')
          for (const top of agent.tops) assert.isAtLeast(top, agent.wordsBottom, 'no button rises over the words')
          for (const bottom of agent.bottoms) assert.isAtMost(bottom, agent.nextTop, 'no button floats over the next block')
          for (const left of agent.lefts) assert.isBelow(left, agent.wordsLeft + 200, 'the row stays at the words’ leading edge')
        }).pipe(Effect.scoped),
      180_000,
    )
  })
})
