import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { fill, openSession, platform, pressKey, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * The Drops panel on the real dev app, at 1280 and 390 px: two people, one installation. The owner sends a text drop
 * through the app's own door (`drop.send`, authorized by a thread the guest may read); the guest's browser then opens
 * the panel from the palette, sees the row in its inbox, opens it and reads the text — and declines it, which clears the
 * payload and leaves the row as the record. The owner's own panel lists the same drop in Sent, where the only action is
 * Revoke.
 *
 * ⌘K opens the panel: a plugin-contributed kind is opened through the generic panel opener, and its island code is
 * fetched only then (nothing of it is in the page's entry chunk).
 *
 * Screenshots under `apps/web/artifacts/` (desktop and phone) with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** The second browser participant this session serves a token for: the guest who receives the drop. */
const guest = 'guest'

/** The app's own door, as the page's connection calls it: the fixtures are written through operations, never input. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))

    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

type DoorCall = (operation: string, input: Schema.Json) => ReturnType<typeof invokeOperation>

const Created = Schema.Struct({ id: Schema.String })
const Sent = Schema.Struct({ drop: Schema.Struct({ id: Schema.String }) })

const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)

/** A thread the guest may read: the thread is what authorizes the send, so a drop to them is a real participant drop. */
const threadForGuest = (call: DoorCall) =>
  Effect.gen(function* () {
    const thread = (yield* decode(Created, yield* call('threads.create', { title: 'Drop proof' }))).id
    yield* call('threads.share', { thread, with: guest, rights: ['read', 'queue'] })

    return thread
  })

/** One text drop from the owner to the guest, through `drop.send`: the payload never travels in a URL or a page. */
const sendText = (call: DoorCall, options: { readonly thread: string; readonly text: string }) =>
  Effect.gen(function* () {
    const sent = yield* decode(
      Sent,
      yield* call('drop.send', {
        target: { kind: 'participant', thread: options.thread, participant: guest },
        payload: { kind: 'text', text: options.text },
        note: 'for the panel proof',
      }),
    )

    return sent.drop.id
  })

/** The palette, open and holding one row: a cold dev server answers the shortcut only once its shell is up. */
const paletteWith = (page: Page, row: { readonly query: string; readonly value: string }) =>
  Effect.gen(function* () {
    const selector = `#palette-list [data-value="${row.value}"]`
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // ⌘K closes a sheet that is already open, so it is only pressed when the input is gone.
      if (!(yield* attachedWithin(page, '#palette-input', 20_000))) {
        yield* pressKey(page, `${modKey}+k`)
        continue
      }
      yield* fill(page, '#palette-input', row.query)
      if (yield* attachedWithin(page, selector, 20_000)) return selector
    }
    yield* seeVisible(page, selector, 60_000)

    return selector
  })

/** Waits for an element to be drawn, bounded: a step that never arrives names its selector. */
const attachedWithin = (page: Page, selector: string, timeout: number) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .waitFor({ state: 'attached', timeout })
      .then(
        () => true,
        () => false,
      ),
  )

/** The panel, from the palette: a plugin-contributed kind is opened through the generic panel opener. */
const openDrops = (page: Page) =>
  Effect.gen(function* () {
    const selector = yield* paletteWith(page, { query: 'Open Drops', value: 'action:panel.open:drop' })
    yield* Effect.promise(() => page.locator(selector).first().click())
    yield* seeVisible(page, '#drop-panel', 60_000)
  })

const inDrop = (id: string) => `#drop-list [data-drop="${id}"]`

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
    assert.isAtLeast(box.width, 44, `${selector} keeps a 44 px target on a phone (width ${box.width})`)
  })

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe('Drops panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a drop the owner sends arrives in the guest inbox, opens as its text, and declines from the phone panel',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]', {
            devArgs: ['--token', 'web-test-owner'],
            // `drop` is off by default and requires `members`; the guest's own server token makes the second browser them.
            env: {
              NOTRECODE_WEB_ENABLE: 'drop,members',
              NOTRECODE_WEB_SECOND_PARTICIPANT: guest,
              NOTRECODE_WEB_SECOND_TOKEN: 'web-test-guest',
            },
          })

          const thread = yield* Effect.gen(function* () {
            const first = yield* open(viewports[0]!)
            const call = yield* door(first)
            const created = yield* threadForGuest(call)
            yield* Effect.promise(() => first.close())

            return created
          })

          for (const viewport of viewports) {
            const text = `the ${viewport.name} staging token is hunter2`

            // The owner sends it and then reads its own Sent box: one drop, two panels, two people.
            const owner = yield* open(viewport)
            const call = yield* door(owner)
            const id = yield* sendText(call, { thread, text })
            yield* openDrops(owner)
            yield* clickOn(owner, '#drop-panel [data-drop-box="outbox"]')
            yield* seeVisible(owner, inDrop(id))
            assert.isNotEmpty(
              yield* Effect.promise(() => owner.locator(`${inDrop(id)} [data-drop-action="revoke"]`).allTextContents()),
              'the sender may revoke a drop it sent',
            )
            yield* paths.shoot(owner, `${viewport.name}-drop-03-sent.png`)

            const guestPage = yield* open(viewport, { as: guest })
            yield* openDrops(guestPage)
            // The inbox lists what arrived, without a reload: the panel follows drop.watch while it is drawn.
            yield* seeVisible(guestPage, inDrop(id))
            yield* seeVisible(guestPage, `${inDrop(id)} [data-drop-action="open"]`)
            yield* paths.shoot(guestPage, `${viewport.name}-drop-01-inbox.png`)

            // A phone taps instead of clicking, so both row controls have to be 44 px targets there.
            if (viewport.touch === true) {
              yield* seeTouchTarget(guestPage, `${inDrop(id)} [data-drop-action="open"]`)
              yield* seeTouchTarget(guestPage, `${inDrop(id)} [data-drop-action="decline"]`)
            }

            yield* clickOn(guestPage, `${inDrop(id)} [data-drop-action="open"]`)
            // The opened drop is its own detail below the list, and a text draws as it arrived.
            yield* seeVisible(guestPage, `[data-drop-detail="${id}"] [data-drop-text]`)
            const shown = yield* Effect.promise(() => guestPage.locator(`[data-drop-detail="${id}"] [data-drop-text]`).innerText())
            assert.strictEqual(shown, text, 'the open drop is the text the owner sent')
            yield* paths.shoot(guestPage, `${viewport.name}-drop-02-opened.png`)

            // Decline clears the payload and says the row stays: the record outlives the item.
            yield* clickOn(guestPage, `${inDrop(id)} [data-drop-action="decline"]`)
            yield* seeVisible(guestPage, '#drop-notice')
            const notice = yield* Effect.promise(() => guestPage.locator('#drop-notice').innerText())
            assert.include(notice, 'Declined: the payload is gone, the row stays as a record.')
            yield* seeVisible(guestPage, `${inDrop(id)} [data-drop-status="declined"]`)

            yield* Effect.promise(() => Promise.all([owner.close(), guestPage.close()]))
          }

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of a send and its two panels: the first
      // palette open waits for Vite to transform the island chunk, which a cold cache makes slow.
      240_000,
    )
  })
})
