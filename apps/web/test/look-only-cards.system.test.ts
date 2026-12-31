import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { desktop, phone, platform, servedSession, shootInto, type Viewport, waitStep } from '@notrecode/web-testing'

/**
 * A thread with a card and a page, seen by somebody who may only look at it, on the real `notre serve`, at 1280 and
 * 390 px (^pgask9dr): the thread says so once, in the View only line where the composer would be, with Ask to edit on
 * the same row, and its card and page
 * draw no notice of their own (owner, 30 Dec: "we shouldnt have that 10 times on the screen … maybe just have it in a
 * banner"). Ask to edit sends one ask and the row says so; once the owner allows it, the row is the plain View only for that person and the owner's Share
 * names them by what they now may do, Edit panels, and when it ends (desktop; the phone's is a scene).
 * `NOTRECODE_SCREENSHOTS=1` writes `thread-look-only-*` under `plugins/members/artifacts/` and `share-editor-*` under
 * `plugins/invites/artifacts/`.
 */

const page =
  '<!doctype html><html><head><title>Packing list</title><meta name="notre-page" content="lake-packing"></head>' +
  '<body><h1>A weekend by the lake</h1><label><input type="checkbox" data-key="towels">Towels</label>' +
  '<script>const box=document.querySelector("input");box.addEventListener("change",()=>notre.state.set("towels",box.checked))' +
  ';notre.state.on(values=>{box.checked=values.towels===true})</script></body></html>'
const card = 'root = Card("Where to go", [Actions([Button("Lake"), Button("Hills")])])'
const drive = 'root = Card("Who drives", [Actions([Button("Sam"), Button("Lee")])])'
const leave = 'root = Card("When to leave", [Actions([Button("Friday"), Button("Saturday")])])'
const ask = 'Plan the weekend'
const script = JSON.stringify([
  { match: ask, toolCalls: [{ name: 'artifacts_put', params: { text: page, mediaType: 'text/html', name: 'packing.html' } }] },
  {
    match: ask,
    text: [
      `Here is the list. Which way?\n\n<!--notreui\n${card}\n-->\n\nAnd who drives?\n\n<!--notreui\n${drive}\n-->\n\nAnd when?\n\n<!--notreui\n${leave}\n-->`,
    ],
  },
])

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Requests = Schema.fromJsonString(Schema.Struct({ requests: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) }))

const banner = '[data-part="view-only"][data-edit-ask]'
const cardNotices = '#messages [data-notreui-card-island] [data-notice], #messages figure[data-artifact-card] [data-notice]'
const askButton = `${banner} [data-edit-ask-action]`

/** Whether the line is one row (the composer card's 44 px, about 52 with the phone's inset; never two lines of text) and its words fit without an ellipsis. */
const oneRow = Effect.fn('look-only line row check')(function* (page: Page, viewport: Viewport) {
  const box = yield* Effect.promise(() => page.locator(banner).first().boundingBox())
  assert.isTrue(box !== null && box.height <= 56, `${viewport.name}: the View only line is one row (${box?.height ?? 'absent'} px)`)
  const clipped = yield* Effect.promise(() =>
    page
      .locator(`${banner} [data-edit-ask-words]`)
      .evaluateAll(words =>
        words.filter(word => word.getClientRects().length > 0).map(word => (word.parentElement?.scrollWidth ?? 0) > (word.parentElement?.clientWidth ?? 0)),
      ),
  )
  assert.deepStrictEqual(clipped, [false], `${viewport.name}: one set of words shows, and it fits`)
})

const inView = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().scrollIntoViewIfNeeded())

describe('web: a card and a page somebody may only look at', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the thread says so once with Ask to edit, its cards say nothing, and Share names the person let edit',
      () =>
        Effect.gen(function* () {
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            mintedOwner: true,
            guests: ['mate'],
            script,
            plugins: {
              'agent-loop': { config: { agents: [{ id: 'default', model: 'scripted/default', tools: ['artifacts.put'] }] } },
              'shared-panels': { enabled: true, config: {} },
            },
          })
          const shootThread = shootInto({ directory: new URL('../../../plugins/members/artifacts', import.meta.url).pathname })
          const shootShare = shootInto({ directory: new URL('../../../plugins/invites/artifacts', import.meta.url).pathname })
          yield* call('owner', 'participants.set', { name: 'Sam' })
          yield* call('mate', 'participants.set', { name: 'Lee' })
          yield* call('owner', 'config.set', { key: 'approvals.mode', value: 'full-access' })
          // With an organization a grant decides: Lee may read and approve, so the page is drawn, and may not write.
          yield* call('owner', 'orgs.create', { id: 'lake-club', name: 'Lake club' })
          const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: 'A weekend by the lake' })).id
          yield* call('owner', 'messages.send', { thread, parts: [{ _tag: 'Text', text: ask }] })
          yield* call('owner', 'agent.run', { threadId: thread, wait: true })
          yield* call('owner', 'threads.share', { thread, with: 'mate', rights: ['read', 'approve'] })

          const signIn = Effect.fn('look-only sign in')(function* (person: string, viewport: Viewport) {
            const tab = yield* open(viewport, `${person} ${viewport.name}`)
            const link = yield* loginLink(person)
            yield* Effect.promise(() => tab.goto(link))
            yield* waitStep({
              page: tab,
              step: `${person} is connected`,
              locator: tab.locator('#connection[data-status="connected"]'),
              state: 'attached',
              timeout: 60_000,
            })
            yield* Effect.promise(() => tab.goto(`${new URL(tab.url()).origin}/?thread=${encodeURIComponent(thread)}`))

            return tab
          })

          for (const viewport of [desktop, phone]) {
            const lee = yield* signIn('mate', viewport)
            yield* waitStep({ page: lee, step: 'the card is drawn', locator: lee.locator('#messages [data-notreui-card-island]').first(), timeout: 30_000 })
            yield* waitStep({ page: lee, step: 'the page is drawn', locator: lee.locator('figure[data-artifact-card="html"]').first(), timeout: 30_000 })
            yield* waitStep({
              page: lee,
              step: 'the thread says Lee may only look',
              locator: lee.locator(`${banner}[data-edit-ask="idle"]`).first(),
              timeout: 30_000,
            })
            yield* oneRow(lee, viewport)
            assert.strictEqual(yield* Effect.promise(() => lee.locator(askButton).count()), 1, 'Ask to edit on the same line')
            assert.strictEqual(yield* Effect.promise(() => lee.locator(banner).count()), 1, 'said once for the whole thread')
            assert.strictEqual(yield* Effect.promise(() => lee.locator(cardNotices).count()), 0, 'the card and the page say nothing of their own')
            assert.strictEqual(yield* Effect.promise(() => lee.locator('#messages [data-notreui-error]').count()), 0, 'no red line on the card')
            assert.isTrue(
              yield* Effect.promise(() =>
                lee.locator('#messages [data-notreui-card-island]').first().getByRole('button', { name: 'Lake', exact: true }).first().isDisabled(),
              ),
              'the card takes no answer',
            )
            assert.strictEqual(yield* Effect.promise(() => lee.locator('#messages [data-notreui-card-island]').count()), 3, 'three cards, none with a notice')
            // A greyed control says why: a pointer resting on the card reads the page's tip, a finger's press one line under it.
            const lake = lee.locator('#messages [data-notreui-card-island]').first().getByRole('button', { name: 'Lake', exact: true }).first()
            const at = yield* Effect.promise(() => lake.boundingBox())
            assert.isNotNull(at)
            if (viewport.touch === true) {
              yield* Effect.promise(() => lee.touchscreen.tap((at?.x ?? 0) + 4, (at?.y ?? 0) + 4))
              yield* waitStep({
                page: lee,
                step: 'a tap on a greyed control says why',
                locator: lee.locator('[data-notreui-look-only]').first(),
                timeout: 10_000,
              })
              assert.strictEqual(yield* Effect.promise(() => lee.locator('[data-notreui-look-only]').count()), 1, 'only under the card pressed')
            } else {
              yield* Effect.promise(() => lee.mouse.move((at?.x ?? 0) + 4, (at?.y ?? 0) + 4))
              yield* waitStep({
                page: lee,
                step: 'a pointer on a greyed control reads why',
                locator: lee.locator('[role="tooltip"]:popover-open', { hasText: 'View only: Ask to edit below' }),
                timeout: 10_000,
              })
              yield* shootThread(lee, `thread-look-only-tip-${viewport.name}.png`)
              yield* Effect.promise(() => lee.mouse.move(1, 1))
            }
            yield* inView(lee, '#messages [data-notreui-card-island]')
            yield* shootThread(lee, `thread-look-only-${viewport.name}.png`)
            // A second press, on the phone, answers the same waiting ask: Sam reads one.
            yield* Effect.promise(() => lee.locator(askButton).click())
            yield* waitStep({
              page: lee,
              step: 'the line says it was asked',
              locator: lee.locator(`${banner}[data-edit-ask="asked"]`).first(),
              timeout: 30_000,
            })
            yield* oneRow(lee, viewport)
            // The press line named the button that is gone now: it goes with the ask.
            yield* waitStep({
              page: lee,
              step: 'the cards stop pointing at Ask to edit',
              locator: lee.locator('[data-notreui-look-only]'),
              state: 'detached',
              timeout: 10_000,
            })
            yield* shootThread(lee, `thread-look-only-asked-${viewport.name}.png`)
          }

          // Sam allows the ask: Share names Lee by what Allow gave, with when it ends, never as somebody who may only look.
          const requests = Schema.decodeUnknownSync(Requests)(yield* call('owner', 'threads.requests', { thread })).requests
          assert.deepStrictEqual(
            requests.map(request => request.kind),
            ['write'],
            'one ask to edit',
          )
          yield* call('owner', 'threads.decide', { request: requests[0]?.id ?? '', allow: true })
          // Lee may edit now: the line is the plain View only for them.
          const leeAfter = yield* signIn('mate', desktop)
          yield* waitStep({
            page: leeAfter,
            step: 'the card is drawn again',
            locator: leeAfter.locator('#messages [data-notreui-card-island]').first(),
            timeout: 30_000,
          })
          yield* waitStep({
            page: leeAfter,
            step: 'the line offers Lee nothing more',
            locator: leeAfter.locator('[data-edit-ask="none"]').first(),
            state: 'attached',
            timeout: 30_000,
          })
          assert.strictEqual(yield* Effect.promise(() => leeAfter.locator(askButton).count()), 0, 'a person let edit reads no Ask to edit')
          // On a phone Share folds into the thread's ⋯ when the bar is full: its phone picture is the scene invites-editor-phone.
          for (const viewport of [desktop]) {
            const sam = yield* signIn('owner', viewport)
            yield* Effect.promise(() => sam.locator('[data-share="open"]').first().click())
            const row = sam.locator('[data-share-person="mate"]')
            yield* waitStep({ page: sam, step: 'Share lists Lee', locator: row, timeout: 30_000 })
            assert.strictEqual(yield* Effect.promise(() => row.getAttribute('data-role')), 'editor', 'Lee shows as let edit')
            assert.include(yield* Effect.promise(() => row.innerText()), 'Until', 'with when the right ends')
            yield* shootShare(sam, `share-editor-${viewport.name}.png`)
          }
          assert.deepStrictEqual([...pageErrors], [])
        }),
      // A served boot, the agent's two steps and four windows on a loaded fleet host.
      300_000,
    )
  })
})
