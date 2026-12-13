import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844 },
]

/** Per viewport: a demo.write (approved in the card), a stop that the gate holds, then the answer to the requested change. */
const script = JSON.stringify(
  viewports.flatMap(viewport => [
    { toolCalls: [{ name: 'demo_write', params: { text: `Release notes for ${viewport.name}` } }] },
    { text: ['Wrote the release notes.'] },
    { text: ['Shortened the notes as asked.'] },
  ]),
)

describe('web: review card', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a gated turn shows its diff in a review card; a line comment and a request for changes reach the agent; accept closes it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script, { devArgs: ['--review-mode', 'human'] })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-review-${name}.png`)

            yield* fill(page, '#message-draft', `Write the release notes (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeAttached(page, '#approve')
            yield* Effect.promise(() => page.locator('#approve').click())

            yield* seeAttached(page, '#review-card[data-status="pending"]')
            yield* seeText(page, '#review-summary', 'Wrote the release notes.')
            yield* seeText(page, '#review-diff', `Release notes for ${viewport.name}`)
            assert.strictEqual(yield* Effect.promise(() => page.locator('#run-state').getAttribute('data-state')), 'waiting', 'the run is held, not done')
            yield* shoot('01-card')

            const line = page.locator('#review-diff [data-line]', { hasText: `Release notes for ${viewport.name}` }).getByRole('button')
            yield* Effect.promise(() => line.click())
            yield* fill(page, '#review-comment-draft', 'Name the version.')
            yield* Effect.promise(() => page.locator('#review-comment-add').click())
            yield* seeText(page, '#review-diff [data-comment]', 'Name the version.')
            yield* shoot('02-comment')

            yield* fill(page, '#review-changes', 'Keep it to one line.')
            yield* Effect.promise(() => page.locator('#review-changes-send').click())
            // The agent answers the request and the gate holds its next stop: a new review for the same run.
            yield* seeText(page, '#review-summary', 'Shortened the notes as asked.')
            yield* seeAttached(page, '#review-card[data-status="pending"]')
            yield* seeText(page, '#messages', 'Keep it to one line.')
            yield* seeText(page, '#messages', 'Name the version.')

            yield* Effect.promise(() => page.locator('#review-accept').click())
            yield* seeText(page, '#review-decided', 'accepted by web-dev')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* shoot('03-accepted')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of turns, approvals and reviews.
      90_000,
    )
  })
})
