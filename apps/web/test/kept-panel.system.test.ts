import { assert, describe, it } from '@effect/vitest'
import type { BrowserContext, Page, WebSocketRoute } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { desktop, openSettings, phone, platform, servedSession, settingsTab, shootInto, type Viewport, waitStep } from '@notrecode/web-testing'

/**
 * A tick made on a page while the connection is gone survives a reload of the tab (^pgkeept5), and closing it (^pgrcvr4t),
 * on the real `notre serve` at 1280 and 390 px. A browser that may keep nothing says to keep it open, and its tick is lost
 * with the tab; a browser that keeps it says so, and after a reload it is saved once the connection is back. A change kept
 * by a closed tab is sent by the same person's next tab, and never by one while the tab that kept it lives; one kept over a
 * month ago is dropped. Signing this device out says how many changes it would delete. `NOTRECODE_SCREENSHOTS=1` writes
 * `kept-<viewport>-*` under `plugins/shared-panels/artifacts/`: `before-*` is the tab that keeps nothing, which reads as the
 * panel did before.
 */

const packingList =
  '<!doctype html><html><head><title>Packing list</title><meta name="notre-page" content="lake-weekend-packing">' +
  '<style>main{display:grid;grid-template-columns:1fr 1fr;column-gap:6px;padding:0 8px}h1{grid-column:1/-1;margin:0;font-size:16px;line-height:32px}label{display:flex;align-items:center;gap:8px;min-height:44px;font-size:14px}input{flex:none;width:18px;height:18px;margin:0}</style></head>' +
  '<body><main><h1>A weekend by the lake</h1>' +
  ['towels', 'torch', 'jackets']
    .map(key => `<label><input type="checkbox" data-key="${key}" disabled>${key[0]?.toUpperCase()}${key.slice(1)}</label>`)
    .join('') +
  '</main><script>const boxes=[...document.querySelectorAll("input")]\n' +
  'notre.state.labels({towels:"Towels",torch:"Torch",jackets:"Jackets"})\n' +
  'for(const box of boxes)box.addEventListener("change",()=>notre.state.set(box.dataset.key,box.checked))\n' +
  'notre.state.on(values=>{for(const box of boxes){box.disabled=false;box.checked=values[box.dataset.key]===true}})</script></body></html>'

const ask = 'Make us a packing list for the lake'
/** The turns are played once each, so each viewport's thread has its own pair. */
const turns = [
  { match: ask, toolCalls: [{ name: 'artifacts_put', params: { text: packingList, mediaType: 'text/html', name: 'packing.html' } }] },
  { match: ask, text: ['Tick what is packed.'] },
]
const script = JSON.stringify([...turns, ...turns])
const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

const cardFrame = 'figure[data-artifact-card="html"] iframe'
const cardNotice = 'figure[data-artifact-card="html"] [data-artifact-notice]'
const keptWords = 'Not connected. Your changes are kept in this browser and saved when the connection is back.'
const openWords = 'Not connected. Keep this open: your changes are saved when the connection is back.'
const signOutWords = '1 change on shared panels in this browser is not saved yet. Signing out deletes it.'
/** Where a browser keeps a shared panel's unsent changes: one entry per panel and writer. */
const outboxKey = 'notrecode.outbox.shared-panels/'

/**
 * The page's connection, which the test cuts (`cut`) or lets through without its calls to set a value (`holdSets`). Routed
 * on the page, not on its context: two tabs of one browser hold their own connection, and only the one cut goes.
 */
interface Wire {
  cut: boolean
  holdSets: boolean
  readonly links: Set<WebSocketRoute>
}

const wired = (page: Page): Effect.Effect<Wire> =>
  Effect.gen(function* () {
    const wire: Wire = { cut: false, holdSets: false, links: new Set() }
    yield* Effect.promise(() =>
      page.routeWebSocket(
        () => true,
        (ws: WebSocketRoute) => {
          if (ws.protocols().includes('vite-hmr')) {
            ws.connectToServer()
            return
          }
          if (wire.cut) {
            void ws.close()
            return
          }
          const server = ws.connectToServer()
          wire.links.add(ws)
          ws.onClose(() => wire.links.delete(ws))
          ws.onMessage(message => {
            // One message can carry several frames, one per line.
            const lines = String(message)
              .split('\n')
              .filter(line => !(wire.holdSets && line.includes('"operation":"sharedPanels.set"')))
            if (lines.length > 0) server.send(lines.join('\n'))
          })
          server.onMessage(message => ws.send(message))
        },
      ),
    )

    return wire
  })

const cut = (wire: Wire) =>
  Effect.promise(async () => {
    wire.cut = true
    await Promise.all([...wire.links].map(link => link.close()))
  })

const tick = (page: Page, label: string) => Effect.promise(() => page.locator(cardFrame).last().contentFrame().getByLabel(label, { exact: true }).click())

const ticked = (page: Page, step: string, key: string) =>
  waitStep({ page, step, locator: page.locator(cardFrame).last().contentFrame().locator(`[data-key="${key}"]:checked`), timeout: 60_000 })

const says = (page: Page, step: string, words: string) =>
  waitStep({ page, step, locator: page.locator(cardNotice, { hasText: words }).first(), timeout: 30_000 })

/**
 * Waits until leaving the page asks the person first, or asks nothing: a closed tab's browser question, which a page
 * prevents only while it holds a change this browser keeps no copy of.
 */
const leavingAsks = (page: Page, step: string, asks: boolean) =>
  Effect.promise(async () => {
    try {
      await page.waitForFunction((expected: boolean) => !globalThis.dispatchEvent(new Event('beforeunload', { cancelable: true })) === expected, asks, {
        timeout: 30_000,
      })
    } catch (error) {
      throw new Error(`${step}: leaving ${asks ? 'never asked' : 'still asks'} after 30000 ms`, { cause: error })
    }
  })

const signOutQuestion = Effect.fn('kept sign out question')(function* <E, R>(
  page: Page,
  viewport: Viewport,
  shoot: (name: string) => Effect.Effect<void, E, R>,
) {
  yield* openSettings(page, viewport)
  yield* settingsTab(page, 'Signed-in browsers')
  yield* Effect.promise(() => page.locator('[data-sessions-action="sign-out"]').click())
  const dialog = page.locator('[data-page-dialog]')
  yield* waitStep({ page, step: 'the sign-out question is drawn', locator: dialog.getByRole('button', { name: 'Sign out', exact: true }) })
  // More signed-in browsers push the button down: the section goes back to its top, so both pictures show the same part.
  yield* Effect.promise(() =>
    page.locator('[data-sessions-action="sign-out"]').evaluate(button => {
      let node = button.parentElement
      while (node !== null && !(node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY))) node = node.parentElement
      node?.scrollTo(0, 0)
    }),
  )
  yield* shoot(`kept-${viewport.name}`)
  const text = yield* Effect.promise(() => dialog.innerText())
  yield* Effect.promise(() => page.keyboard.press('Escape'))
  yield* waitStep({ page, step: 'the question is gone', locator: dialog.getByRole('button', { name: 'Sign out', exact: true }), state: 'detached' })
  // Settings itself closes too, or it covers the card the next tick is made on.
  yield* Effect.promise(() => page.keyboard.press('Escape'))
  yield* waitStep({ page, step: 'Settings is closed', locator: page.getByRole('dialog'), state: 'detached' })

  return text
})

describe('web: a tick made without a connection', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'is lost with a tab that keeps nothing, and saved after a reload by one that keeps it; signing out says it would go',
      () =>
        Effect.gen(function* () {
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            mintedOwner: true,
            script,
            plugins: {
              'agent-loop': { config: { agents: [{ id: 'default', model: 'scripted/default', tools: ['artifacts.put'] }] } },
              'shared-panels': { enabled: true, config: {} },
            },
          })
          const shootTo = shootInto({ directory: new URL('../../../plugins/shared-panels/artifacts', import.meta.url).pathname })
          yield* call('owner', 'config.set', { key: 'approvals.mode', value: 'full-access' })
          // The sign-out question is read in the Settings dialog, which a served session opens in a tab by default.
          yield* call('owner', 'config.set', { key: 'web.settingsOpensIn', value: 'overlay' })

          for (const viewport of [desktop, phone]) {
            const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: `A weekend by the lake, ${viewport.name}` })).id
            yield* call('owner', 'messages.send', { thread, parts: [{ _tag: 'Text', text: ask }] })
            yield* call('owner', 'agent.run', { threadId: thread, wait: true })
            const threadUrl = (page: Page) => `${new URL(page.url()).origin}/?thread=${encodeURIComponent(thread)}`

            const signIn = Effect.fn('kept sign in')(function* (name: string, keepsNothing: boolean) {
              const page = yield* open(viewport, `${name} ${viewport.name}`)
              if (keepsNothing) {
                // A browser that refuses this tab's storage: the panel keeps nothing, and says what it said before.
                yield* Effect.promise(() =>
                  page.addInitScript(() => {
                    const setItem = Storage.prototype.setItem
                    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
                      if (this === globalThis.localStorage && key.startsWith('notrecode.outbox.shared-panels/'))
                        throw new DOMException('full', 'QuotaExceededError')
                      setItem.call(this, key, value)
                    }
                  }),
                )
              }
              const wire = yield* wired(page)
              const link = yield* loginLink('owner')
              yield* Effect.promise(() => page.goto(link))
              yield* waitStep({
                page,
                step: 'the owner is connected',
                locator: page.locator('#connection[data-status="connected"]'),
                state: 'attached',
                timeout: 60_000,
              })

              return { page, wire }
            })
            const visit = Effect.fn('kept visit')(function* (page: Page) {
              yield* Effect.promise(() => page.goto(threadUrl(page)))
              yield* waitStep({ page, step: 'the page is drawn', locator: page.locator(cardFrame).last(), timeout: 30_000 })
              yield* waitStep({
                page,
                step: 'the page has its values',
                locator: page.locator(cardFrame).last().contentFrame().locator('input:not([disabled])').first(),
              })
            })

            // Before: the tab keeps nothing, says to keep it open, and its tick goes with it.
            const before = yield* signIn('before', true)
            yield* visit(before.page)
            const beforeQuestion = yield* signOutQuestion(before.page, viewport, name => shootTo(before.page, `${name}-before-sign-out.png`))
            assert.notInclude(beforeQuestion, 'shared panels', 'nothing kept, nothing said')
            yield* cut(before.wire)
            yield* tick(before.page, 'Towels')
            yield* says(before.page, 'the tab says to keep it open', openWords)
            yield* leavingAsks(before.page, 'a tab that keeps nothing asks before it closes', true)
            yield* shootTo(before.page, `kept-${viewport.name}-before-offline.png`)
            yield* Effect.promise(() => before.page.close())

            // After: the tab keeps the tick, says so, and a reload saves it once the connection is back.
            const after = yield* signIn('after', false)
            yield* visit(after.page)
            yield* cut(after.wire)
            yield* tick(after.page, 'Towels')
            yield* says(after.page, 'the tab says the tick is kept', keptWords)
            yield* leavingAsks(after.page, 'a tab that keeps the tick asks nothing before it closes', false)
            yield* shootTo(after.page, `kept-${viewport.name}-after-offline.png`)
            yield* Effect.promise(() => after.page.reload({ waitUntil: 'domcontentloaded' }))
            after.wire.cut = false
            yield* waitStep({
              page: after.page,
              step: 'connected again after the reload',
              locator: after.page.locator('#connection[data-status="connected"]'),
              state: 'attached',
              timeout: 90_000,
            })
            yield* ticked(after.page, 'the kept tick is back after the reload', 'towels')

            // Somebody who never saw the tick reads it from the server.
            const reader = yield* signIn('reader', false)
            yield* visit(reader.page)
            yield* ticked(reader.page, 'the server holds the tick', 'towels')
            yield* Effect.promise(() => reader.page.close())

            // A change the server has not answered yet is counted before this device signs out.
            after.wire.holdSets = true
            yield* tick(after.page, 'Torch')
            const afterQuestion = yield* signOutQuestion(after.page, viewport, name => shootTo(after.page, `${name}-after-sign-out.png`))
            assert.include(afterQuestion, signOutWords)
            yield* Effect.promise(() => after.page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one served process, Chromium, per viewport three tabs, a reload and a reconnect.
      300_000,
    )

    it.effect(
      'a change that gave way to a newer one shows the person’s values, and Use mine saves them all in one press',
      () =>
        Effect.gen(function* () {
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            mintedOwner: true,
            script,
            plugins: {
              'agent-loop': { config: { agents: [{ id: 'default', model: 'scripted/default', tools: ['artifacts.put'] }] } },
              'shared-panels': { enabled: true, config: {} },
            },
          })
          const shootTo = shootInto({ directory: new URL('../../../plugins/shared-panels/artifacts', import.meta.url).pathname })
          yield* call('owner', 'config.set', { key: 'approvals.mode', value: 'full-access' })

          for (const viewport of [desktop, phone]) {
            const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: `Gave way, ${viewport.name}` })).id
            yield* call('owner', 'messages.send', { thread, parts: [{ _tag: 'Text', text: ask }] })
            yield* call('owner', 'agent.run', { threadId: thread, wait: true })
            const threadUrl = (page: Page) => `${new URL(page.url()).origin}/?thread=${encodeURIComponent(thread)}`

            const signIn = Effect.fn('gave way sign in')(function* (name: string) {
              const page = yield* open(viewport, `${name} ${viewport.name}`)
              const wire = yield* wired(page)
              const link = yield* loginLink('owner')
              yield* Effect.promise(() => page.goto(link))
              yield* waitStep({
                page,
                step: 'the owner is connected',
                locator: page.locator('#connection[data-status="connected"]'),
                state: 'attached',
                timeout: 60_000,
              })

              return { page, wire }
            })
            const visit = Effect.fn('gave way visit')(function* (page: Page) {
              yield* Effect.promise(() => page.goto(threadUrl(page)))
              yield* waitStep({ page, step: 'the page is drawn', locator: page.locator(cardFrame).last(), timeout: 30_000 })
              yield* waitStep({
                page,
                step: 'the page has its values',
                locator: page.locator(cardFrame).last().contentFrame().locator('input:not([disabled])').first(),
              })
            })
            const checkedIs = (page: Page, step: string, key: string, checked: boolean) =>
              waitStep({
                page,
                step,
                locator: page
                  .locator(cardFrame)
                  .last()
                  .contentFrame()
                  .locator(`[data-key="${key}"]${checked ? ':checked' : ':not(:checked)'}`),
                timeout: 60_000,
              })

            // The other person ticks two boxes first: the server holds both.
            const reader = yield* signIn('reader')
            yield* visit(reader.page)
            yield* tick(reader.page, 'Towels')
            yield* tick(reader.page, 'Torch')
            yield* checkedIs(reader.page, 'the server holds the two ticks', 'towels', true)
            yield* checkedIs(reader.page, 'the server holds the second tick', 'torch', true)

            // This tab sees both ticks, loses its connection, and unticks both while it is gone.
            const owner = yield* signIn('owner tab')
            yield* visit(owner.page)
            yield* checkedIs(owner.page, 'the tab sees both ticks', 'towels', true)
            yield* cut(owner.wire)
            yield* tick(owner.page, 'Towels')
            yield* tick(owner.page, 'Torch')
            yield* says(owner.page, 'the tab says the changes are kept', keptWords)

            // Meanwhile the other person unticks both and ticks them again: the newer values are ticked.
            for (const label of ['Towels', 'Torch']) {
              yield* tick(reader.page, label)
              yield* tick(reader.page, label)
            }
            yield* checkedIs(reader.page, 'the other person’s newer ticks are saved', 'towels', true)

            // The connection is back: both changes give way, and the notice names the person’s own values.
            owner.wire.cut = false
            yield* waitStep({
              page: owner.page,
              step: 'the tab is connected again',
              locator: owner.page.locator('#connection[data-status="connected"]'),
              state: 'attached',
              timeout: 90_000,
            })
            yield* waitStep({
              page: owner.page,
              step: 'the notice says the changes gave way',
              locator: owner.page.locator(cardNotice, { hasText: 'changed elsewhere meanwhile' }).first(),
              timeout: 60_000,
            })
            yield* shootTo(owner.page, `gave-way-${viewport.name}-notice.png`)
            yield* says(owner.page, 'the notice names the values that gave way', 'Your values: Towels off, Torch off.')

            // Use mine: one press saves both values over the newer ones.
            yield* waitStep({
              page: owner.page,
              step: 'Use mine is offered',
              locator: owner.page.locator('figure[data-artifact-card="html"] [data-artifact-use-mine]').first(),
            })
            yield* Effect.promise(() => owner.page.locator('figure[data-artifact-card="html"] [data-artifact-use-mine]').first().click())
            yield* waitStep({
              page: owner.page,
              step: 'the notice goes once used',
              locator: owner.page.locator(cardNotice, { hasText: 'changed elsewhere' }),
              state: 'detached',
              timeout: 60_000,
            })
            yield* checkedIs(owner.page, 'the tab shows its values', 'towels', false)
            yield* checkedIs(owner.page, 'the tab shows the second value', 'torch', false)
            yield* Effect.promise(() => reader.page.close())
            const again = yield* signIn('reader again')
            yield* visit(again.page)
            yield* checkedIs(again.page, 'the server holds the person’s towels', 'towels', false)
            yield* checkedIs(again.page, 'the server holds the person’s torch', 'torch', false)
            yield* shootTo(owner.page, `gave-way-${viewport.name}-used.png`)
            yield* Effect.promise(() => again.page.close())
            yield* Effect.promise(() => owner.page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one served process, Chromium, per viewport three tabs, a cut connection and a reconnect.
      300_000,
    )

    it.effect(
      'survives closing the tab: the next tab of the same person sends it, a live tab keeps its own, and one kept a month ago goes',
      () =>
        Effect.gen(function* () {
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            mintedOwner: true,
            script,
            plugins: {
              'agent-loop': { config: { agents: [{ id: 'default', model: 'scripted/default', tools: ['artifacts.put'] }] } },
              'shared-panels': { enabled: true, config: {} },
            },
          })
          const shootTo = shootInto({ directory: new URL('../../../plugins/shared-panels/artifacts', import.meta.url).pathname })
          yield* call('owner', 'config.set', { key: 'approvals.mode', value: 'full-access' })
          // The sign-out is pressed in the Settings dialog, which a served session opens in a tab by default.
          yield* call('owner', 'config.set', { key: 'web.settingsOpensIn', value: 'overlay' })
          const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: 'A weekend by the lake, two tabs' })).id
          yield* call('owner', 'messages.send', { thread, parts: [{ _tag: 'Text', text: ask }] })
          yield* call('owner', 'agent.run', { threadId: thread, wait: true })

          /** A tab of this person in a browser context of its own: the sign-in link sets that context's session. */
          const signIn = Effect.fn('kept tabs sign in')(function* (name: string) {
            const page = yield* open(desktop, name)
            const wire = yield* wired(page)
            const link = yield* loginLink('owner')
            yield* Effect.promise(() => page.goto(link))
            yield* waitStep({
              page,
              step: 'the owner is connected',
              locator: page.locator('#connection[data-status="connected"]'),
              state: 'attached',
              timeout: 60_000,
            })

            return { page, wire }
          })
          /** A page of that browser: another tab of the same person, with the same storage and the same session. */
          const beside = Effect.fn('kept tab beside')(function* (browser: BrowserContext, label: string) {
            const tab = yield* Effect.promise(() => browser.newPage())
            tab.on('pageerror', error => pageErrors.push(`${label}: ${error.message}`))
            tab.setDefaultTimeout(60_000)

            return tab
          })
          /** The tab of this person that keeps a change and then closes: a browser of its own. */
          const first = yield* signIn('first tab')
          const browser = first.page.context()
          // The host the signed-in tabs are on, which the browser resolves to the server: a page of the same browser keeps it.
          const site = new URL(first.page.url()).origin
          const visit = Effect.fn('kept tabs visit')(function* (page: Page) {
            yield* Effect.promise(() => page.goto(`${site}/?thread=${encodeURIComponent(thread)}`))
            yield* waitStep({ page, step: 'the page is drawn', locator: page.locator(cardFrame).last(), timeout: 30_000 })
            yield* waitStep({
              page,
              step: 'the page has its values',
              locator: page.locator(cardFrame).last().contentFrame().locator('input:not([disabled])').first(),
            })
          })
          const checkedIs = (page: Page, step: string, key: string, checked: boolean) =>
            waitStep({
              page,
              step,
              locator: page
                .locator(cardFrame)
                .last()
                .contentFrame()
                .locator(`[data-key="${key}"]${checked ? ':checked' : ':not(:checked)'}`),
              timeout: 60_000,
            })
          /** The changes this browser keeps, one entry per panel and writer. */
          const keptKeys = (page: Page) =>
            Effect.promise(() => page.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix)), outboxKey))
          /** When each change this browser keeps was kept. */
          const keptAts = (page: Page) =>
            Effect.promise(() =>
              page.evaluate(
                prefix =>
                  Object.entries(localStorage)
                    .filter(([key]) => key.startsWith(prefix))
                    .map(([, value]) => {
                      const entry: { at: number } = JSON.parse(value)
                      return entry.at
                    }),
                outboxKey,
              ),
            )
          /** Waits until this browser keeps exactly `wanted` changes. */
          const keepsOnly = (page: Page, step: string, wanted: number) =>
            Effect.promise(async () => {
              try {
                await page.waitForFunction(
                  ([prefix, count]) => Object.keys(localStorage).filter(key => key.startsWith(prefix)).length === count,
                  [outboxKey, wanted] as const,
                  { timeout: 30_000 },
                )
              } catch (error) {
                const left = await page.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix)), outboxKey)
                throw new Error(`${step} after 30000 ms; still kept: ${left.join(' | ')}`, { cause: error })
              }
            })
          /**
           * Ages every change this browser keeps to 2001: over a month before any clock this runs on, which is what a
           * browser nobody came back to holds.
           */
          const longAgo = 1_000_000_000_000
          const ageKept = (page: Page) =>
            Effect.promise(() =>
              page.waitForFunction(
                ([prefix, at]) => {
                  for (const [key, value] of Object.entries(localStorage)) {
                    if (!key.startsWith(prefix)) continue
                    const entry: { at: number } = JSON.parse(value)
                    if (entry.at !== at) {
                      entry.at = at
                      localStorage.setItem(key, JSON.stringify(entry))
                    }
                  }
                  return true
                },
                [outboxKey, longAgo] as const,
                { timeout: 30_000 },
              ),
            )

          // One tab ticks a box with no connection: the change is kept, and closing that tab asks the person nothing.
          yield* visit(first.page)
          yield* cut(first.wire)
          yield* tick(first.page, 'Towels')
          yield* says(first.page, 'the first tab says the tick is kept', keptWords)
          yield* leavingAsks(first.page, 'a tab that keeps the tick asks nothing before it closes', false)
          yield* shootTo(first.page, 'kept-tab-first-kept.png')

          // Kept under its writer, never under the bare panel: two tabs of one panel never overwrite each other's entry.
          const kept = yield* keptKeys(first.page)
          assert.strictEqual(kept.length, 1, 'the browser keeps the first tab’s change')
          assert.match(kept[0] ?? '', /%20[^/]+$/, 'the entry is named after its writer')

          // Nobody else may send it while its tab lives: the server holds no tick.
          const reader = yield* signIn('reader tab')
          yield* visit(reader.page)
          yield* checkedIs(reader.page, 'the server does not hold the tick while its tab lives', 'towels', false)

          // The first tab closes, and the same person's next tab sends what it left.
          yield* Effect.promise(() => first.page.close())
          const secondTab = yield* beside(browser, 'second tab')
          const secondWire = yield* wired(secondTab)
          yield* visit(secondTab)
          yield* ticked(secondTab, 'the second tab shows the tick the closed tab kept', 'towels')
          yield* shootTo(secondTab, 'kept-tab-second-sent.png')
          yield* visit(reader.page)
          yield* ticked(reader.page, 'the server holds the tick of the closed tab', 'towels')

          // A change kept over a month ago is not sent weeks late: the next page drops it.
          const stale = yield* signIn('stale tab')
          yield* visit(stale.page)
          yield* cut(stale.wire)
          yield* tick(stale.page, 'Torch')
          yield* says(stale.page, 'the stale tab says the tick is kept', keptWords)
          yield* ageKept(stale.page)
          const keptAt = yield* keptAts(stale.page)
          assert.ok(keptAt.length === 1 && keptAt.every(at => at === longAgo), `the change is kept over a month ago: ${keptAt.join(', ')}`)
          // The next page needs its connection to draw the card, and the panel it opens is what drops the stale change.
          stale.wire.cut = false
          yield* Effect.promise(() => stale.page.reload({ waitUntil: 'domcontentloaded' }))
          yield* keepsOnly(stale.page, 'a change kept over a month ago is dropped', 0)
          yield* visit(reader.page)
          yield* checkedIs(reader.page, 'a change kept over a month ago was never sent', 'torch', false)
          yield* checkedIs(reader.page, 'the tick kept by the closed tab is still saved', 'towels', true)

          // A tab of this browser has a change it has not sent when another tab of it signs the person out.
          yield* cut(secondWire)
          yield* tick(secondTab, 'Torch')
          yield* says(secondTab, 'the second tab says its tick is kept', keptWords)
          const thirdTab = yield* beside(browser, 'third tab')
          yield* wired(thirdTab)
          yield* visit(thirdTab)
          yield* openSettings(thirdTab, desktop)
          yield* settingsTab(thirdTab, 'Signed-in browsers')
          yield* Effect.promise(() => thirdTab.locator('[data-sessions-action="sign-out"]').click())
          yield* Effect.promise(() => thirdTab.locator('[data-page-dialog]').getByRole('button', { name: 'Sign out', exact: true }).click())
          yield* keepsOnly(secondTab, 'signing out in another tab keeps nothing for the person', 0)
          // Nothing this tab does afterwards is kept either, until the person signs in again.
          yield* tick(secondTab, 'Jackets')
          yield* keepsOnly(secondTab, 'a change made after the sign-out is kept nowhere', 0)
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one served process, Chromium, four tabs (two of one browser), two reloads and a reconnect.
      300_000,
    )
  })
})
