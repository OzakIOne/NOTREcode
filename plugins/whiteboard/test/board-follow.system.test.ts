import { assert, describe, it } from '@effect/vitest'
import { desktop, paletteRow, phone, platform, servedSession, shootInto } from '@notrecode/web-plugin/testing'
import type { Page } from '@playwright/test'
import { Effect, Path, Schema } from 'effect'

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

/**
 * Following somebody onto a board (slice 4b): Lee works on one board of a thread shared with Sam while Sam's boards
 * panel shows another. Sam follows Lee: Sam's open boards panel shows Lee's board and follows Lee's view there, and no
 * panel opens for it (D2). On a phone, the following tag's Show brings the board followed forward (^pgphn4vw). A real `notre serve`
 * with presence on. Pictures under `plugins/whiteboard/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */

/**
 * What the following tag covers on a phone: the bottom bar's places, a shown composer's buttons and a board's tools must
 * stay reachable, so the tag's box ends above them. Each name is a box the tag overlaps.
 */
const tagCovers = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const tag = document.querySelector('#follow-frame-tag')?.getBoundingClientRect()
      if (tag === undefined) return ['no tag']
      const shown = (selector: string) =>
        [...document.querySelectorAll(selector)].map(element => element.getBoundingClientRect()).filter(box => box.width > 0 && box.height > 0)
      const boxes = [
        ...shown('#phone-nav').map(box => ['bar', box] as const),
        ...shown('[data-part="composer"]').map(box => ['composer', box] as const),
        ...shown('.excalidraw .App-bottom-bar').map(box => ['board tools', box] as const),
      ]
      return boxes
        .filter(([, box]) => tag.bottom > box.top + 0.5 && tag.top < box.bottom && tag.right > box.left && tag.left < box.right)
        .map(([name, box]) => `${name}: tag ${Math.round(tag.top)}–${Math.round(tag.bottom)}, ${name} from ${Math.round(box.top)}`)
    }),
  )

const waitFor = (page: Page, selector: string, state: 'visible' | 'attached' | 'detached' = 'visible') =>
  Effect.promise(() => page.locator(selector).first().waitFor({ state, timeout: 60_000 }))

/** Signs in, shows the thread and opens the boards panel beside it from the palette and the pane menu, with `board` open. */
const openBeside = (page: Page, link: string, thread: string, board: string) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.goto(link))
    yield* waitFor(page, '#connection[data-status="connected"]', 'attached')
    yield* Effect.promise(() => page.goto(new URL(`/?panel=p1&view=thread&thread=${thread}`, link).href))
    yield* waitFor(page, '#messages')
    yield* paletteRow({ page, query: 'Open Whiteboards', value: 'action:panel.open:whiteboard' })
    // It opens as a tab of the thread's group: the pane menu's Split right puts it beside the thread.
    yield* waitFor(page, '[data-board-action="open"]')
    yield* Effect.promise(() => page.locator('[data-wb-center] [data-wb-menu]').first().click())
    yield* Effect.promise(() => page.locator('[data-wb-center] [data-wb-action="splitRight"]').first().click())
    yield* waitFor(page, '#messages')
    yield* waitFor(page, `[data-board="${board}"] [data-board-action="open"]`)
    yield* Effect.promise(() => page.locator(`[data-board="${board}"] [data-board-action="open"]`).first().click())
    yield* waitFor(page, `[data-board-open="${board}"] [data-board-canvas] canvas`)
  })

/** Follows `who` from the thread header's people list, as a person does: the stack, then their row. */
const followFromHeader = (page: Page, who: string) =>
  Effect.gen(function* () {
    yield* waitFor(page, `[data-presence="watching"] [data-watcher="${who}"]`)
    yield* Effect.promise(() => page.locator('#presence-chip').first().click())
    yield* waitFor(page, `[data-follow="${who}"]`)
    yield* Effect.promise(() => page.locator(`[data-follow="${who}"]`).first().click())
  })

describe('web: following somebody onto a board', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the open boards panel shows the board of the person followed and follows their view, at 1280 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '..', 'artifacts') })
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            guests: ['mate'],
            plugins: {
              whiteboard: { enabled: true, config: {} },
              'shared-panels': { enabled: true, config: {} },
              presence: { enabled: true, config: {} },
            },
          })
          yield* call('owner', 'participants.set', { name: 'Sam' })
          yield* call('mate', 'participants.set', { name: 'Lee' })
          const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: 'Login' })).id
          yield* call('owner', 'threads.share', { thread, with: 'mate' })
          yield* call('owner', 'messages.send', { thread, parts: [{ _tag: 'Text', text: 'Two boards: the login flow and the sign-up form.' }] })
          const created = (title: string, shapes: ReadonlyArray<Schema.Json>) =>
            Effect.map(call('owner', 'whiteboard.create', { thread, title, shapes }), text => Schema.decodeUnknownSync(Created)(text).id)
          const login = yield* created('Login flow', [
            { kind: 'rectangle', id: 'client', text: 'Client' },
            { kind: 'rectangle', id: 'server', text: 'Server' },
            { kind: 'arrow', from: 'client', to: 'server' },
          ])
          const signUp = yield* created('Sign-up form', [
            { kind: 'rectangle', id: 'email', text: 'Email' },
            { kind: 'rectangle', id: 'password', text: 'Password' },
            { kind: 'rectangle', id: 'submit', text: 'Create account' },
          ])

          // Lee works on the sign-up board beside the thread: a press on it makes it the place Lee's heartbeat names.
          const lee = yield* open(desktop, 'lee desktop')
          yield* openBeside(lee, yield* loginLink('mate'), thread, signUp)
          const canvas = lee.locator(`[data-board-open="${signUp}"] [data-board-canvas]`)
          const box = yield* Effect.promise(() => canvas.boundingBox())
          assert.isNotNull(box)
          if (box === null) return
          yield* Effect.promise(() => lee.mouse.click(box.x + box.width / 2, box.y + box.height / 2))
          yield* Effect.promise(() => lee.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 30, { steps: 8 }))

          // Sam has the login board open beside the thread, then follows Lee.
          const sam = yield* open(desktop, 'sam desktop')
          yield* openBeside(sam, yield* loginLink('owner'), thread, login)
          yield* shoot(sam, 'wb-follow-desktop-01-before.png')
          const panels = yield* Effect.promise(() => sam.locator('[data-board-open]').count())
          yield* followFromHeader(sam, 'mate')

          // Sam's panel shows Lee's board, and the editor follows Lee's view there.
          yield* waitFor(sam, `[data-board-open="${signUp}"] [data-board-canvas] canvas`)
          yield* Effect.promise(() =>
            sam
              .locator(`[data-board-open="${signUp}"] [data-board-following="Lee"]`)
              .first()
              .waitFor({ state: 'attached', timeout: 30_000 })
              .catch(async (error: unknown) => {
                // What the page knew, so a red says which link of the chain broke.
                const seen = await sam.evaluate(() => ({
                  html: [...document.documentElement.attributes].filter(each => each.name.startsWith('data-follow')).map(each => `${each.name}=${each.value}`),
                  canvas: [...(document.querySelector('[data-board-canvas]')?.attributes ?? [])].map(each => `${each.name}=${each.value}`),
                  people: [...document.querySelectorAll('.excalidraw .UserList__wrapper [title], .excalidraw .Avatar')].map(
                    each => each.getAttribute('title') ?? each.textContent,
                  ),
                }))
                throw new Error(`not following Lee on the board: ${JSON.stringify(seen)}`, { cause: error })
              }),
          )
          assert.strictEqual(yield* Effect.promise(() => sam.locator('[data-board-open]').count()), panels, 'no boards panel opened for it (D2)')
          yield* waitFor(sam, '[data-wb-tab]:has-text("Sign-up form")')
          yield* shoot(sam, 'wb-follow-desktop-02-following.png')

          assert.deepStrictEqual([...pageErrors], [])
        }),
      300_000,
    )

    // ^pgphn4vw: a phone shows one pane, and its people list lives in the thread's header, so the board Sam's panel
    // switches to stays behind the thread while Sam follows: the following tag offers Show, which brings it forward.
    it.effect(
      'on a phone, following somebody from the thread header offers the board they work on, and Show brings it forward, at 390 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '..', 'artifacts') })
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            guests: ['mate'],
            plugins: {
              whiteboard: { enabled: true, config: {} },
              'shared-panels': { enabled: true, config: {} },
              presence: { enabled: true, config: {} },
            },
          })
          yield* call('owner', 'participants.set', { name: 'Sam' })
          yield* call('mate', 'participants.set', { name: 'Lee' })
          const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: 'Login' })).id
          yield* call('owner', 'threads.share', { thread, with: 'mate' })
          yield* call('owner', 'messages.send', { thread, parts: [{ _tag: 'Text', text: 'Two boards: the login flow and the sign-up form.' }] })
          const created = (title: string, shapes: ReadonlyArray<Schema.Json>) =>
            Effect.map(call('owner', 'whiteboard.create', { thread, title, shapes }), text => Schema.decodeUnknownSync(Created)(text).id)
          const login = yield* created('Login flow', [
            { kind: 'rectangle', id: 'client', text: 'Client' },
            { kind: 'rectangle', id: 'server', text: 'Server' },
          ])
          const signUp = yield* created('Sign-up form', [
            { kind: 'rectangle', id: 'email', text: 'Email' },
            { kind: 'rectangle', id: 'submit', text: 'Create account' },
          ])

          const lee = yield* open(desktop, 'lee desktop')
          yield* openBeside(lee, yield* loginLink('mate'), thread, signUp)
          const canvas = lee.locator(`[data-board-open="${signUp}"] [data-board-canvas]`)
          const box = yield* Effect.promise(() => canvas.boundingBox())
          assert.isNotNull(box)
          if (box === null) return
          yield* Effect.promise(() => lee.mouse.click(box.x + box.width / 2, box.y + box.height / 2))
          yield* Effect.promise(() => lee.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 30, { steps: 8 }))

          // Sam, on a phone, opens the boards as a tab of the thread with the login board, and goes back to the thread.
          const sam = yield* open(phone, 'sam phone')
          const samLink = yield* loginLink('owner')
          yield* Effect.promise(() => sam.goto(samLink))
          yield* waitFor(sam, '#connection[data-status="connected"]', 'attached')
          yield* Effect.promise(() => sam.goto(new URL(`/?panel=p1&view=thread&thread=${thread}`, samLink).href))
          yield* waitFor(sam, '#messages')
          yield* paletteRow({ page: sam, query: 'Open Whiteboards', value: 'action:panel.open:whiteboard' })
          yield* waitFor(sam, `[data-board="${login}"] [data-board-action="open"]`)
          yield* Effect.promise(() => sam.locator(`[data-board="${login}"] [data-board-action="open"]`).first().click())
          yield* waitFor(sam, `[data-board-open="${login}"] [data-board-canvas] canvas`)
          // A phone has no tab strip: its More sheet lists the open panels, the thread among them.
          yield* Effect.promise(() => sam.locator('#open-sidebar').tap())
          yield* waitFor(sam, '#sidebar [data-wb-phone-more-sheet]')
          const threadRow = sam.locator('#sidebar [data-wb-tab-list-item]', { hasText: 'Login', hasNotText: 'flow' }).first()
          yield* Effect.promise(() =>
            threadRow.tap({ timeout: 30_000 }).catch(async (cause: unknown) => {
              throw new Error(`no row of the thread among ${JSON.stringify(await sam.locator('#sidebar [data-wb-tab-list-item]').allTextContents())}`, {
                cause,
              })
            }),
          )
          yield* waitFor(sam, '#messages')
          yield* shoot(sam, 'wb-follow-phone-01-before.png')
          yield* followFromHeader(sam, 'mate')
          yield* waitFor(sam, '#follow-frame')
          // The phone keeps the thread: the tag offers Lee's board, and Sam's own press brings that tab forward (D2).
          yield* waitFor(sam, '#follow-frame-show')
          assert.deepStrictEqual(yield* tagCovers(sam), [], 'the tag stands above the composer and the bar')
          yield* shoot(sam, 'wb-follow-phone-02-following.png')
          yield* Effect.promise(() => sam.locator('#follow-frame-show').tap())

          // What the phone shows after the press: the board Lee works on, followed there, and the follow goes on.
          yield* Effect.promise(() =>
            sam
              .locator(`[data-board-open="${signUp}"] [data-board-following="Lee"]`)
              .first()
              .waitFor({ state: 'visible', timeout: 30_000 })
              .catch(async (cause: unknown) => {
                const seen = await sam.evaluate(
                  signUpId => ({
                    messagesShown: (document.querySelector('#messages')?.getBoundingClientRect().width ?? 0) > 0,
                    boardAttached: document.querySelector(`[data-board-open="${signUpId}"]`) !== null,
                    boardShown: (document.querySelector(`[data-board-open="${signUpId}"]`)?.getBoundingClientRect().width ?? 0) > 0,
                    follow: document.querySelector('#follow-frame')?.textContent?.trim() ?? null,
                  }),
                  signUp,
                )
                throw new Error(
                  `the phone does not show Lee's board: ${JSON.stringify({ ...seen, open: await sam.locator('[data-wb-tab-list-item]').allTextContents() })}`,
                  { cause },
                )
              }),
          )
          assert.include(yield* Effect.promise(() => sam.locator('#follow-frame-name').innerText()), 'Lee', 'Show keeps the follow')
          // Their part of the board, fitted to 390 px: a view that missed the drawing makes Excalidraw offer to scroll back.
          yield* Effect.promise(() => sam.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))))
          assert.strictEqual(
            yield* Effect.promise(() => sam.locator(`[data-board-open="${signUp}"] .scroll-back-to-content`).count()),
            0,
            'the followed view shows the drawing',
          )
          yield* waitFor(sam, '#follow-frame-show', 'detached')
          yield* shoot(sam, 'wb-follow-phone-03-board.png')
          assert.deepStrictEqual(yield* tagCovers(sam), [], 'on the board, the tag stands above the board tools and the bar')
          assert.deepStrictEqual([...pageErrors], [])
        }),
      300_000,
    )
  })
})
