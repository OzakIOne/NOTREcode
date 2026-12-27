import { assert, describe, it } from '@effect/vitest'
import { expect, type Page, type WebSocketRoute } from '@playwright/test'
import { Effect, Path } from 'effect'
import { fill, liveTimeout, openSession, openStatus, platform, press, seeGone, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A server that answers no read of a thread's subagents for a while, in the real app at 1280 and 390 px (owner 2026-12-26:
 * the same red error stood under every turn): the rows stay, nothing is said at first, then one quiet line for the whole
 * thread, and Retry takes it away once the server answers.
 *
 * Screenshots under `plugins/delegation/artifacts/subagents-out-of-date/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]
const names = ['Count apples', 'Count pears', 'Count plums']
const footer = '[data-slot-item="delegation.turn"] [data-part="summary"]'
const line = '[data-stale-line]'

interface Wire {
  /** The page's reads of the subagents wait at the server's door. */
  silent: boolean
  /** The reads that wait there, each sent on once the server answers again. */
  held: Array<() => void>
  /** The connection's checks still without an answer. */
  pings: number
}

/** Holds the reads back and never drops one: a slow server answers late, and the page may join a read it gave up a moment ago. */
const listen = (page: Page, wire: Wire) =>
  Effect.promise(() =>
    page.context().routeWebSocket(
      () => true,
      (ws: WebSocketRoute) => {
        const server = ws.connectToServer()
        if (ws.protocols().includes('vite-hmr')) return
        ws.onMessage(message => {
          const text = String(message)
          if (text.includes('"_tag":"Ping"')) wire.pings++
          if (wire.silent && /"operation":"delegation\.(?:pageTurnChildren|threadSubagents|running)"/u.test(text)) wire.held.push(() => server.send(message))
          else server.send(message)
        })
        server.onMessage(message => {
          if (String(message).includes('"_tag":"Pong"')) wire.pings--
          ws.send(message)
        })
      },
    ),
  )

describe('web: subagents a slow server does not answer for', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'three silent reads keep the rows and say one quiet line, which an answer takes away',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const script = JSON.stringify([
            ...Array.from({ length: 12 }, () => ({ match: '^"Question: Did this subagent finish', text: ['{"verdict":"pass"}'] })),
            ...viewports.flatMap(viewport => {
              const lead = `Lead on ${viewport.name}`

              return [
                {
                  match: lead,
                  toolCalls: [
                    { name: 'agent_delegate', params: { tasks: names.map(name => ({ task: `${name} on ${viewport.name}`, agent: 'worker', title: name })) } },
                  ],
                },
                ...Array.from({ length: 6 }, () => ({ match: lead, text: ['All counted.'] })),
                ...names.map(name => ({ match: `${name} on ${viewport.name}`, text: ['Counted.'] })),
              ]
            }),
          ])
          const { open, paths, pageErrors, invoke } = yield* openSession(script, {
            devArgs: ['--project', path.resolve(import.meta.dirname, '..')],
            artifacts: new URL('../artifacts', import.meta.url).pathname,
          })
          yield* invoke('config.set', {
            key: 'agent-loop.agents',
            value: [
              { id: 'default', tools: ['agent.delegate'], model: 'scripted/default' },
              { id: 'worker', tools: [], model: 'scripted/default' },
            ],
          })
          yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const wire: Wire = { silent: false, held: [], pings: 0 }
            yield* listen(page, wire)
            yield* Effect.promise(() => page.clock.install())
            yield* Effect.promise(() => page.reload())
            yield* fill(page, '#message-draft', `Lead on ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeVisible(page, `${footer}[aria-expanded="false"]`, 60_000)
            yield* press(page, `${footer}[aria-expanded="false"]`, 'Enter')
            const rows = page.locator('[data-slot-item="delegation.turn"] [data-turn-subagent]')
            yield* Effect.promise(() => expect.poll(() => rows.count(), { timeout: 30_000 }).toBe(3))
            const threadId = new URL(page.url()).searchParams.get('thread') ?? ''
            const shoot = (name: string) => paths.shoot(page, `subagents-out-of-date/${viewport.name}-${name}.png`)

            wire.silent = true
            yield* invoke('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text: 'A note, so the page reads again.' }] })
            // A second at a time, each check of the connection answered before the next: a jump would drop a live connection.
            const pass = (seconds: number) =>
              Effect.promise(async () => {
                for (let second = 0; second < seconds; second++) {
                  await page.clock.fastForward(1_000)
                  await expect.poll(() => wire.pings, { timeout: 15_000 }).toBeLessThanOrEqual(0)
                }
              })
            yield* pass(20)
            assert.isAbove(wire.held.length, 0)
            assert.strictEqual(yield* Effect.promise(() => page.locator(line).count()), 0)
            yield* pass(100)
            yield* openStatus(page, '', line)
            yield* shoot('01-out-of-date')
            assert.strictEqual(yield* Effect.promise(() => page.locator(line).count()), 1)
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-slot-item="delegation.turn"] [role="alert"]').count()), 0)
            assert.strictEqual(yield* Effect.promise(() => rows.count()), 3)

            // Between two tries: a try under way would be answered without the press.
            yield* pass(1).pipe(
              Effect.andThen(Effect.promise(() => page.locator('[data-stale-line="waits"]').count())),
              Effect.repeat({ until: count => count > 0 }),
              Effect.timeout('60 seconds'),
            )
            wire.silent = false
            for (const send of wire.held.splice(0)) send()
            yield* press(page, `${line} button`, 'Enter')
            yield* seeGone(page, line)
            yield* shoot('02-answered')
            assert.strictEqual(yield* Effect.promise(() => rows.count()), 3)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Two whole turns with three subagents each and two minutes of page time, one per screen size.
      liveTimeout * 2,
    )
  })
})
