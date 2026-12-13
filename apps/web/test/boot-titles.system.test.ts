import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round Y4: after a reload the rail and the tabs wore their raw kind ids (`vcs-history`, `workstream.work`) and
 * generic icons, and a panel said 'No plugin provides "threads" panels any more', until the plugins' UI registered. The
 * page now draws the titles and icons this device last saw, and a `ui.contributions` read that failed is asked again
 * instead of counting as "nothing is registered".
 *
 * The page's socket is proxied: `hold` keeps the server's answer to `ui.contributions` back (a slow server), `fail`
 * answers the first one with a failure (a server that failed the read) and lets the next through.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

interface Plan {
  mode: 'pass' | 'hold' | 'fail'
  readonly held: Array<() => void>
}

const plan: Plan = { mode: 'pass', held: [] }

const invokeId = (message: string | Buffer, operation: string) => {
  if (typeof message !== 'string' || !message.includes(`"operation":"${operation}"`)) return undefined
  return /"id":"([^"]+)"/u.exec(message)?.[1]
}

const routesSockets = (page: Page) =>
  Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      ws => {
        if (ws.protocols().includes('vite-hmr')) {
          ws.connectToServer()
          return
        }
        const server = ws.connectToServer()
        const watched = new Set<string>()
        ws.onMessage(message => {
          const id = invokeId(message, 'ui.contributions')
          if (id !== undefined && plan.mode === 'fail') {
            plan.mode = 'pass'
            ws.send(
              JSON.stringify({ _tag: 'Failure', id, error: { _tag: 'OperationFailed', operationId: 'ui.contributions', error: { message: 'injected' } } }),
            )
            return
          }
          if (id !== undefined && plan.mode === 'hold') watched.add(id)
          server.send(message)
        })
        server.onMessage(message => {
          const held = typeof message === 'string' ? [...watched].find(id => message.includes(`"id":"${id}"`)) : undefined
          if (held === undefined) {
            ws.send(message)
            return
          }
          watched.delete(held)
          plan.held.push(() => ws.send(message))
        })
      },
    ),
  )

/** Each rail item and tab as it reads: its panel id and its text. */
const titles = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() =>
      Object.fromEntries([...document.querySelectorAll('[data-wb-tab]')].map(tab => [tab.getAttribute('data-wb-tab') ?? '', (tab.textContent ?? '').trim()])),
    ),
  )

const gone = (page: Page) => Effect.promise(() => page.getByText('No plugin provides').count())

const loaded = (page: Page) => Effect.promise(() => page.locator('[data-plugins="loaded"]').waitFor({ timeout: 30_000 }))

describe('a reload before the plugins’ UI registered', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'wears the titles this device last saw, never raw kind ids, and a failed read is asked again instead of saying the plugins are gone',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(desktop)
          yield* routesSockets(page)
          yield* Effect.promise(() => page.reload())
          yield* loaded(page)
          const seen = yield* titles(page)
          assert.isAbove(Object.keys(seen).length, 1, 'the default layout restores several rail items and tabs')

          // A slow server: the layout is drawn, the plugins' UI has not answered.
          plan.mode = 'hold'
          yield* Effect.promise(() => page.reload())
          yield* Effect.promise(() => page.locator('[data-plugins="pending"] [data-wb-rail-item]').first().waitFor({ timeout: 30_000 }))
          assert.deepStrictEqual(yield* titles(page), seen, 'each rail item and tab wears the title it had before the reload')
          assert.strictEqual(yield* gone(page), 0, 'no panel says its plugin is gone while the plugins load')
          plan.mode = 'pass'
          for (const release of plan.held.splice(0)) release()
          yield* loaded(page)
          assert.deepStrictEqual(yield* titles(page), seen)

          // A server that failed the read once: the page asks again rather than registering nothing.
          plan.mode = 'fail'
          yield* Effect.promise(() => page.reload())
          yield* loaded(page)
          assert.strictEqual(plan.mode, 'pass', 'the first read was answered with the failure')
          assert.strictEqual(yield* gone(page), 0, 'no panel says its plugin is gone after a failed read')
          assert.deepStrictEqual(yield* titles(page), seen, 'the rail keeps every view after a failed read')

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      // One dev process and one Chromium page: a boot and three reloads.
      90_000,
    )
  })
})
