import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, webmcpBrowser } from './dev-session.ts'
import { pairedTools } from './paired-page.ts'

const viewport = { name: 'desktop', width: 1280, height: 800 }
const script = JSON.stringify([
  { toolCalls: [{ name: 'goals_create', params: { objective: 'Ship the release notes.', maxRounds: 5 } }] },
  { text: ['Goal set.'] },
])

describe('web: thread archive holds', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens the unfinished goal hold through the thread command',
      () =>
        Effect.gen(function* () {
          const { open } = yield* openSession(script, { browserArgs: webmcpBrowser })
          const page = yield* open(viewport)
          yield* fill(page, '#message-draft', 'Work on the release notes')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeAttached(page, '[data-goal-row]')
          const { call } = yield* pairedTools(page, viewport)
          const result = yield* call('page.thread.holds')
          assert.isFalse(result.isError, result.content[0]?.text ?? '')
          yield* seeText(page, '#thread-holds', 'goal')
        }).pipe(Effect.scoped),
      // 120 s: a fresh copy pays the dev server's cold Vite compile of the page (measured 61.7 s here with the fleet's
      // gates running, 36.8 s for the navigation alone), then the scripted turn and the holds read. The navigation has
      // its own budget in the session (`navigationTimeout`).
      120_000,
    )
  })
})
