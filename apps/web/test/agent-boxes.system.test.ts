import { assert, describe, it } from '@effect/vitest'
import { pageTools } from '@notrecode/webmcp/driver'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { desktop, DevSession, pairedTools, phone, seeAttached, seeText, seeVisible, SessionLayer } from '@notrecode/web-testing'
import { boxOf, door, everyClaim, isSquareTarget, showThread } from './fixtures/boxes.ts'

/**
 * What only a real browser shows of the agent menu and of WebMCP, whose content is checked in the test process
 * (`agent-presets`, `page-actions`): a menu whose rows stay under the pointer, a 44 px trigger, and a page that fetches no
 * WebMCP code once the plugin is off. One session holds them all; each case opens its own pages and closes them.
 */

const Created = Schema.Struct({ id: Schema.String })

/** A thread's own address, drawn: the layout has restored its panels. */
const laidOut = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 20_000 }))

/** The button that opens the agent menu. */
const trigger = '[data-thread-tools]:not([disabled])'

const closing = (page: Page) => Effect.promise(() => page.close())

/** Reads after the popover placed itself, which it does a frame after its size changes. */
const placedTop = (page: Page, selector: string) =>
  Effect.promise(async () => {
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    return (await page.locator(selector).boundingBox())?.y ?? Number.NaN
  })

const script = JSON.stringify([{ text: ['Done.'] }])

describe('web: the boxes of the agent menu, and the files WebMCP fetches', () => {
  it.layer(SessionLayer({ script }), { excludeTestServices: true, timeout: '90 seconds' })(it => {
    it.effect(
      'the agent menu tints its tile, hugs a one-line brief, and opens from a 44 px target on a phone',
      () =>
        Effect.gen(function* () {
          const { open } = yield* DevSession
          const first = yield* open(desktop)
          yield* seeVisible(first, trigger)
          const tint = yield* Effect.promise(() =>
            first
              .locator('[data-agent-glyph]')
              .first()
              .evaluate(element => getComputedStyle(element).backgroundColor),
          )
          // The details hug the shown row: a one-line brief reserves no empty three-line block (94 px).
          yield* Effect.promise(() => first.locator(trigger).click())
          yield* seeVisible(first, '[data-agent-option="reviewer"]')
          yield* placedTop(first, '[data-agent-option="default"]')
          const detail = yield* boxOf(first, '[data-agent-detail]')
          const small = yield* open(phone)
          yield* seeAttached(small, trigger)
          yield* Effect.promise(() => small.locator('#composer-more').click())
          yield* everyClaim({
            'the tile is tinted, never a colourless outline': Effect.sync(() => assert.notStrictEqual(tint, 'rgba(0, 0, 0, 0)')),
            'the default profile’s one-line brief and policy fit one tight block': Effect.sync(() => assert.isAtMost(detail.height, 64)),
            'a thumb can open it': isSquareTarget(small, '[data-more-entry="page:agent"]'),
          })
          yield* closing(small)
          yield* closing(first)
        }),
      30_000,
    )

    // Owner 2026-12-13 (video): the pointer resting on the line between two rows flickered the menu. The menu hangs above
    // its trigger, so a taller brief under the pointer pushed every row up, the row under the still pointer changed to
    // one with a shorter brief, the rows dropped back, and so on. The details area keeps the height of the tallest brief.
    it.effect(
      'the agent menu’s rows stay put between agents with short and long briefs',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* DevSession
          const first = yield* open(desktop)
          // An agent is saved only with a model: this session's turns run on the scripted provider's.
          const call = yield* door(first)
          yield* call('agents.save', {
            create: true,
            agent: {
              handle: 'wordy',
              name: 'Wordy',
              model: 'scripted/default',
              description: 'A brief long enough to wrap onto a second line in the agent menu details. '.repeat(2),
            },
          })
          yield* closing(first)

          // In a thread the composer is at the bottom and the menu hangs above its trigger, where a taller brief would push the
          // rows up. On the empty page the menu opens downwards, and its rows stay whatever the brief does.
          const { id } = yield* Schema.decodeUnknownEffect(Created)(yield* invoke('threads.create', { title: 'Presets steady' }))
          const page = yield* open(desktop)
          yield* showThread(page, id)
          yield* seeVisible(page, `[data-thread-panel="${id}"] ${trigger}`)
          yield* Effect.promise(() => page.locator(`[data-thread-panel="${id}"] ${trigger}`).click())
          yield* seeVisible(page, '[data-agent-option="wordy"]')
          yield* Effect.promise(() => page.locator('[data-agent-option="default"]').hover())
          yield* seeText(page, '[data-agent-detail="default"]', 'All tools')
          const before = yield* placedTop(page, '[data-agent-option="default"]')
          assert.isBelow(before, (yield* boxOf(page, `[data-thread-panel="${id}"] ${trigger}`)).y, 'the menu hangs above its trigger')
          yield* Effect.promise(() => page.locator('[data-agent-option="wordy"]').hover())
          yield* seeAttached(page, '[data-agent-detail="wordy"]')
          assert.strictEqual(yield* placedTop(page, '[data-agent-option="default"]'), before, 'a longer brief under the pointer never moves the rows')
          yield* closing(page)
        }),
      30_000,
    )

    // Last: it turns a plugin off for the whole session.
    it.effect(
      'a browser without WebMCP gets the polyfill it opted into once paired, and with the plugin off loads neither it nor the bridge',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* DevSession
          const page = yield* open(desktop)
          const bridge: Array<string> = []
          page.on('request', request => {
            if (/\/(page-agent|polyfill)[^/]*\.(js|ts)/u.test(request.url())) bridge.push(request.url())
          })
          const hasContext = () => Effect.promise(() => page.evaluate(() => 'modelContext' in document))
          const reload = Effect.promise(() => page.reload()).pipe(Effect.andThen(seeAttached(page, '#connection[data-status="connected"]')))
          assert.isFalse(yield* hasContext(), 'this Chromium has no WebMCP')
          yield* Effect.promise(() => page.evaluate(() => localStorage.setItem('notrecode.webmcp.polyfill', 'mcp-b')))
          yield* reload
          assert.isFalse(yield* hasContext(), 'the page’s tools stay off until a trusted pairing')
          const paired = yield* pairedTools(page, desktop)
          yield* paired.list
          yield* Effect.promise(() => pageTools(page).ready(['page.state'], { timeoutMillis: 10_000 }))
          assert.isTrue((yield* Effect.promise(() => pageTools(page).call('page.state'))).isError, 'the page’s own registry cannot authenticate a caller')
          assert.isAbove(bridge.length, 0, 'the bridge and the polyfill came as files of their own')

          yield* invoke('plugins.disable', { id: 'webmcp' })
          bridge.length = 0
          yield* reload
          yield* laidOut(page)
          assert.isFalse(yield* hasContext(), 'the polyfill is not installed')
          assert.deepStrictEqual(bridge, [], 'the bridge and the polyfill are not fetched')
          yield* closing(page)
        }),
      30_000,
    )

    it.effect('no case left an error on a page', () =>
      Effect.gen(function* () {
        const { pageErrors } = yield* DevSession
        assert.deepStrictEqual(pageErrors, [])
      }),
    )
  })
})
