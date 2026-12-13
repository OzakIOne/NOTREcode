import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { fill, openSession, platform, pressKey, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * The Pools panel on the real dev app, at 1280 and 390 px: two participants of one installation share a pool, one offers
 * compute capacity and the other leases it, and the panel draws the three sections the pool holds — the offers, the
 * leases and the ledger. The pool's owner withdraws the offer after the panel asks, and the lease holder releases the
 * lease.
 *
 * The fixtures are written through the app's own door (`pools.create`, `pools.join`, `pools.offer`, `pools.lease`), never
 * through clicks: what the panel reads is what the operations answered.
 *
 * Screenshots under `apps/web/artifacts/` (desktop and phone) with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** The second participant this session serves a token for: the member who offers the capacity. */
const guest = 'guest'

/** The app's own door, as the page's connection calls it: every fixture is an operation, not simulated input. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))

    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

type DoorCall = (operation: string, input: Schema.Json) => ReturnType<typeof invokeOperation>

/** What the four fixtures below answer: the pool, the offer it gained and the lease taken from it. */
const CreatedPool = Schema.Struct({ id: Schema.String, resource: Schema.NullOr(Schema.String) })
const Offered = Schema.Struct({ id: Schema.String })
const Leased = Schema.Struct({ id: Schema.String })

const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)

/** One pool with one lease, made by the two callers the way two members make it: join, offer, then lease. */
const seed = (owner: DoorCall, member: DoorCall, id: string) =>
  Effect.gen(function* () {
    const pool = yield* decode(CreatedPool, yield* owner('pools.create', { id, name: id }))
    yield* member('pools.join', { pool: pool.id })
    const offer = yield* decode(Offered, yield* member('pools.offer', { pool: pool.id, offer: { capacity: { _tag: 'Compute', labels: ['local'], slots: 1 } } }))
    const lease = yield* decode(Leased, yield* owner('pools.lease', { pool: pool.id, need: { _tag: 'Compute', labels: ['local'] } }))

    return { pool: pool.id, offer: offer.id, lease: lease.id }
  })

/** The panel, from the palette: a plugin-contributed kind is opened through the generic panel opener. */
const openPools = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeVisible(page, '#palette-input', 20_000)
    // A cold dev server transforms the island chunk on the first open, so the row appears once the palette is filled.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      yield* fill(page, '#palette-input', 'Open Pools')
      const row = page.locator('#palette-list [role="option"][data-value="action:panel.open:pools"]')
      const present = yield* Effect.promise(() =>
        row
          .first()
          .waitFor({ timeout: 20_000 })
          .then(
            () => true,
            () => false,
          ),
      )
      if (present) {
        yield* Effect.promise(() => row.first().click())
        break
      }
      if (attempt === 2) {
        const names = yield* Effect.promise(() => page.locator('#palette-list [role="option"]').allTextContents())
        assert.fail(`the palette lists no "Open Pools" row: ${names.join(' | ')}`)
      }
    }
    yield* seeVisible(page, '#pools-panel', 60_000)
  })

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

const section = (name: 'offers' | 'leases' | 'ledger') => `[data-pools-section="${name}"]`

/**
 * Waits for the panel's notice to say what the last action did. A timeout reports the line the panel drew instead, so a
 * refusal names its own reason rather than a bare "not found".
 */
const seeNotice = (page: Page, expected: RegExp) =>
  Effect.gen(function* () {
    const shown = yield* Effect.promise(() =>
      page
        .locator('#pools-notice')
        .filter({ hasText: expected })
        .first()
        .waitFor({ timeout: 20_000 })
        .then(
          () => true,
          () => false,
        ),
    )
    if (shown) return
    const drawn = yield* Effect.promise(() =>
      page
        .locator('#pools-notice')
        .innerText()
        .catch(() => '(none)'),
    )
    assert.fail(`the panel never said ${String(expected)}: notice "${drawn}"`)
  })

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
    assert.isAtLeast(box.width, 44, `${selector} keeps a 44 px target on a phone (width ${box.width})`)
  })

describe('Pools panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws the pool, withdraws an offer after asking, releases the lease, at 1280 and 390',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]', {
            devArgs: ['--token', 'web-test-owner'],
            // `pools` is off by default: nothing is shared until someone asks for it. The second token makes the
            // offering member a participant of its own.
            env: {
              NOTRECODE_WEB_ENABLE: 'pools',
              NOTRECODE_WEB_SECOND_PARTICIPANT: guest,
              NOTRECODE_WEB_SECOND_TOKEN: 'web-test-guest',
            },
          })

          for (const viewport of viewports) {
            // Each viewport acts on its own pool: the desktop run withdraws one offer and releases one lease, so the
            // phone starts from a pool of its own, made the same way by the same two members.
            const pool = `team-${viewport.name}`
            const page = yield* open(viewport)
            const seeded = yield* Effect.gen(function* () {
              const member = yield* open(viewport, { as: guest })
              const made = yield* seed(yield* door(page), yield* door(member), pool)
              yield* Effect.promise(() => member.close())

              return made
            })

            yield* openPools(page)
            // The panel opens on the first pool it lists and reads it; this viewport's pool is one of several now.
            yield* clickOn(page, `[data-pools-pool="${pool}"]`)
            yield* seeVisible(page, `[data-pools-pool="${pool}"][aria-pressed="true"]`, 30_000)

            // Three sections: what the pool is offered, what it handed out, and who gave and took what.
            yield* seeVisible(page, `${section('offers')} [data-offer="${seeded.offer}"]`, 30_000)
            yield* seeVisible(page, `${section('leases')} [data-lease="${seeded.lease}"]`)
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-pools-section]').count()), 3, 'the panel draws three sections')
            // Two members, both with a line: the ledger is the pool's, and it names everyone.
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-ledger-member]').count()), 2, 'both members are on the ledger')
            yield* paths.shoot(page, `${viewport.name}-pools-01-pool.png`)

            // A phone taps: the two actions that change a pool are 44 px targets there.
            if (viewport.touch === true) {
              yield* seeTouchTarget(page, `[data-offer-withdraw="${seeded.offer}"]`)
              yield* seeTouchTarget(page, `[data-lease-release="${seeded.lease}"]`)
            }

            // Withdraw asks first: the question names the offer, and nothing left the pool yet.
            yield* clickOn(page, `[data-offer-withdraw="${seeded.offer}"]`)
            yield* seeVisible(page, `[data-withdraw-confirm="${seeded.offer}"]`)
            const question = yield* Effect.promise(() => page.locator(`[data-withdraw-confirm="${seeded.offer}"]`).innerText())
            assert.include(question, 'No new lease picks it')
            yield* paths.shoot(page, `${viewport.name}-pools-02-withdraw.png`)
            yield* clickOn(page, `[data-withdraw-confirm-yes="${seeded.offer}"]`)
            yield* seeNotice(page, /is withdrawn: no new lease picks it/)
            yield* seeVisible(page, `[data-offer="${seeded.offer}"] [data-offer-state="withdrawn"]`, 30_000)
            assert.lengthOf(yield* Effect.promise(() => page.locator(`[data-offer-withdraw="${seeded.offer}"]`).all()), 0)

            // Release ends the lease the panel's own participant holds; the row stays as the record.
            yield* clickOn(page, `[data-lease-release="${seeded.lease}"]`)
            yield* seeNotice(page, /released: its offer takes a new lease now/)
            yield* seeVisible(page, `[data-lease="${seeded.lease}"] [data-lease-state="released"]`, 30_000)
            yield* paths.shoot(page, `${viewport.name}-pools-03-released.png`)

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + kernel) and Chromium, then two viewports of a pool, a withdrawal and a release:
      // the first palette open waits for Vite to transform the island chunk, which a cold cache makes slow.
      240_000,
    )
  })
})
