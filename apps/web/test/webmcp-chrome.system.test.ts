import { assert, describe, it } from '@effect/vitest'
import { PageAccessibilitySnapshot } from '@notrecode/webmcp/contracts'
import { Devtools } from '@notrecode/webmcp/devtools'
import { pageTools } from '@notrecode/webmcp/driver'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { AxTree, compareWithPlatform, platformNames } from './ax-tree.ts'
import { devServer, platform, webmcpBrowser } from './dev-session.ts'
import { chromeExecutable, launchChrome } from '@notrecode/web-testing'
import { callerAt, pairingTools } from './paired-page.ts'

/**
 * WebMCP chunk 3's no-Playwright journey: Chrome started directly (no Playwright launch, no Playwright page), the
 * person's clicks sent as trusted DevTools `Input` events, and the agent's side through `page.tools` / `page.call` on the
 * pairing that click made. `NOTRECODE_CHROME=<a desktop Chrome>` runs it against that browser instead of Playwright's
 * Chromium binary.
 */

const script = JSON.stringify([{ toolCalls: [{ name: 'demo_write', params: { text: 'Notes from Chrome' } }] }, { text: ['Wrote the notes.'] }])

const State = Schema.Struct({ renderRevision: Schema.Int })
const Waited = Schema.Struct({ waited: Schema.Boolean, renderRevision: Schema.Int })
const Layout = Schema.Struct({
  layout: Schema.Struct({ groups: Schema.Array(Schema.Struct({ panels: Schema.Array(Schema.Struct({ kind: Schema.String })) })) }),
})

/**
 * Runs in the page: resolves once `selector` matches (holding `text`, when given), on the DOM's own mutations. It holds no
 * timer: the DevTools request that carries it gives up after 20 s, and `see` names what never came.
 */
const appears = (input: { readonly selector: string; readonly text?: string }) =>
  new Promise<true>(resolve => {
    const found = () => {
      const element = document.querySelector(input.selector)
      return element !== null && (input.text === undefined || (element.textContent ?? '').includes(input.text))
    }
    if (found()) return resolve(true)
    const observer = new MutationObserver(() => {
      if (!found()) return
      observer.disconnect()
      resolve(true)
    })
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  })

/** Runs in the page: the centre of the first visible match of `selector`, or of the button whose name is `name`. */
const centreOf = (input: { readonly selector?: string; readonly name?: string }) => {
  const candidates =
    input.selector === undefined
      ? [...document.querySelectorAll('button')].filter(button => (button.getAttribute('aria-label') ?? button.textContent ?? '').trim() === input.name)
      : [...document.querySelectorAll(input.selector)]
  const element = candidates.find(candidate => candidate.getClientRects().length > 0)
  if (element === undefined) return null
  element.scrollIntoView({ block: 'center' })
  const box = element.getBoundingClientRect()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

describe('webmcp: a paired Chrome tab driven without Playwright', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a person pairs and decides through real input; the agent opens, types and reads through the pairing, and the reads match Chrome’s tree',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { ready, scratch } = yield* devServer(script, { env: { NOTRECODE_WEB_WEBMCP_READS: '1' } })
          const profile = path.join(scratch, 'chrome-profile')
          yield* fs.makeDirectory(profile, { recursive: true })
          const chrome = yield* launchChrome({ executable: yield* chromeExecutable, profile, args: webmcpBrowser })

          yield* Devtools.withPage({ endpoint: chrome.endpoint, action: 'the no-Playwright journey' }, page =>
            Effect.gen(function* () {
              // A cold dev server's first page can take longer than one 20 s request: three of them bound the wait.
              const see = (selector: string, text?: string) =>
                Effect.tryPromise({ try: () => page.evaluate(appears, text === undefined ? { selector } : { selector, text }), catch: cause => cause }).pipe(
                  Effect.retry({ times: 2 }),
                  Effect.mapError(cause => new Error(`the page never showed ${selector}${text === undefined ? '' : ` with "${text}"`}: ${String(cause)}`)),
                  Effect.orDie,
                )
              /** A person's click: a trusted mouse press and release at the control's centre, as a pointer makes it. */
              const personClicks = (target: { readonly selector?: string; readonly name?: string }) =>
                Effect.gen(function* () {
                  const centre = yield* Effect.promise(() => page.evaluate(centreOf, target))
                  assert.isNotNull(centre, `a visible ${JSON.stringify(target)}`)
                  const at = { x: centre?.x ?? 0, y: centre?.y ?? 0 }
                  yield* page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at })
                  yield* page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...at })
                  yield* page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...at })
                })

              yield* page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
              yield* page.send('Page.navigate', { url: ready.url })
              yield* see('#connection[data-status="connected"]')

              // Native WebMCP is there, and a default page registers nothing on it (webmcp-bridges F1).
              // `names()` throws on a page without `document.modelContext`.
              assert.deepStrictEqual(
                yield* Effect.promise(() => pageTools(page).names()),
                [],
                'this Chrome has document.modelContext and the page registered no tool on it',
              )

              yield* personClicks({ name: 'Pair WebMCP' })
              yield* see('#webmcp-pairing-id')
              const meta = yield* Effect.promise(() =>
                page.evaluate(
                  () => ({
                    pairing: document.querySelector('#webmcp-pairing-id')?.textContent?.trim() ?? '',
                    ws: document.querySelector('meta[name="notrecode-ws"]')?.getAttribute('content') ?? '',
                    token: document.querySelector('meta[name="notrecode-token"]')?.getAttribute('content') ?? '',
                  }),
                  {},
                ),
              )
              assert.match(meta.pairing, /^[a-f0-9-]{36}$/u, 'the strip shows the pairing id the click minted')
              const { call, list } = pairingTools(callerAt({ origin: meta.ws.replace(/^ws/u, 'http'), token: meta.token }), meta.pairing)
              const ok = (tool: string, input: typeof Schema.Json.Type = {}) =>
                Effect.tap(call(tool, input), answer => Effect.sync(() => assert.isFalse(answer.isError, `${tool}: ${answer.content[0]?.text ?? ''}`)))

              const names = (yield* list).map(tool => tool.name)
              assert.includeMembers(names, ['page.state', 'page.layout.open', 'page.composer.type', 'page.accessibilitySnapshot', 'page.wait'])
              for (const decision of ['page.composer.send', 'page.approval.approve']) assert.notInclude(names, decision, `${decision} stays the person's`)

              // The agent opens a panel and a thread and types; the page really changes.
              yield* ok('page.layout.open', { kind: 'settings' })
              const kinds = Schema.decodeUnknownSync(Layout)((yield* ok('page.state')).structuredContent).layout.groups.flatMap(group =>
                group.panels.map(panel => panel.kind),
              )
              assert.include(kinds, 'settings')
              yield* ok('page.thread.new')
              yield* ok('page.composer.type', { text: 'Write the notes from Chrome' })
              assert.isTrue((yield* call('page.composer.send', { confirm: true })).isError, 'the agent cannot send')
              yield* personClicks({ selector: '#send' })

              // The turn parks on an approval; a forged decision is refused and the person's click decides.
              yield* see('#approve')
              assert.isTrue((yield* call('page.approval.approve', { confirm: true })).isError)
              assert.isTrue((yield* call('tools.call', { operation: 'runs.approve', input: { confirm: true } })).isError)
              const before = Schema.decodeUnknownSync(State)((yield* ok('page.state')).structuredContent).renderRevision
              yield* personClicks({ selector: '#approve' })
              const waited = Schema.decodeUnknownSync(Waited)((yield* ok('page.wait', { renderRevision: before, timeoutMs: 5_000 })).structuredContent)
              assert.isTrue(waited.waited, 'the approval rendered a later frame, observed as an event')
              yield* see('[data-thread-panel]', 'Wrote the notes.')

              // The DOM/ARIA reading checked against Chrome's own accessibility tree over the same DevTools connection.
              const snapshot = Schema.decodeUnknownSync(PageAccessibilitySnapshot)((yield* ok('page.accessibilitySnapshot')).structuredContent)
              const platformTree = platformNames(Schema.decodeUnknownSync(AxTree)(yield* page.send('Accessibility.getFullAXTree', {})))
              const { named, missing } = compareWithPlatform(snapshot, platformTree)
              assert.isAtLeast(named.length, 4, 'the snapshot names the controls the page shows')
              assert.isBelow(missing.length / named.length, 0.2, `at most a fifth outside Chrome's tree: ${JSON.stringify(missing.slice(0, 5))}`)
            }),
          )
        }).pipe(Effect.provide(Devtools.layer), Effect.scoped),
      // Justified: one dev process and one Chrome started cold, a gated turn the person approves, and a full accessibility tree.
      180_000,
    )
  })
})
