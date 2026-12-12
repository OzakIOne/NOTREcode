import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { openMenu, openSession, platform, seeAttached, seeVisible, type Viewport, webmcpBrowser } from './dev-session.ts'
import { pairedTools } from './paired-page.ts'
import { jjIdentity, makeProject, pluginsOffByDefault } from './all-kinds-session.ts'

/**
 * Typing never remounts the field typed into (owner round 13 item 12: one letter in the Settings search redrew the page
 * and blurred the field). Every text field of every Settings section, of every panel kind the launcher opens, and the
 * composer is typed into one key at a time; after each key the focused element is still the node typed into, attached.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const fieldSelector = [
  'input:not([type])',
  'input[type="text"]',
  'input[type="search"]',
  'input[type="url"]',
  'input[type="email"]',
  'input[type="number"]',
  'textarea',
  '[contenteditable="true"]',
].join(', ')

/** Tags the visible, enabled text fields under `container` with an index; answers how many. */
const tagFields = (page: Page, container: string) =>
  Effect.promise(() =>
    page.evaluate(
      ({ container, fieldSelector }) => {
        for (const old of document.querySelectorAll('[data-typing-probe]')) old.removeAttribute('data-typing-probe')
        const root = document.querySelector(container)
        if (root === null) return 0
        let index = 0
        for (const field of root.querySelectorAll(fieldSelector)) {
          if (!(field instanceof HTMLElement) || field.closest('[hidden], [inert]') !== null) continue
          if (field.matches(':disabled, [readonly]') || field.getClientRects().length === 0) continue
          field.setAttribute('data-typing-probe', String(index))
          index += 1
        }
        return index
      },
      { container, fieldSelector },
    ),
  )

/**
 * Types two keys then erases them, one key at a time, into the tagged field `index`; each key after which the focus left
 * the node, or the node left the page, is one line. The value is put back so the session's settings stay as they were.
 */
const typeKeepingFocus = (page: Page, label: string, index: number) =>
  Effect.promise(async () => {
    // Read and focused without Playwright's auto-wait: a field another one's blur took away is skipped, not waited on.
    const handle = await page.evaluateHandle(selector => document.querySelector(selector), `[data-typing-probe="${index}"]`)
    const field = handle.asElement()
    if (field === null) return []
    const found = await field.evaluate(element => {
      if (!(element instanceof HTMLElement)) return null
      element.focus()
      return {
        described: `${element.tagName.toLowerCase()}#${element.id}[${element.getAttribute('aria-label') ?? ''}]`,
        numeric: element instanceof HTMLInputElement && element.type === 'number',
        focused: document.activeElement === element,
      }
    })
    if (found === null || !found.focused) return []
    const { described, numeric } = found
    const lost: Array<string> = []
    for (const key of numeric ? ['1', '2', 'Backspace', 'Backspace'] : ['x', 'q', 'Backspace', 'Backspace']) {
      await page.keyboard.press(key)
      // The node typed into, compared by identity: a redraw that put an equal field in its place still fails.
      const state = await field.evaluate(element => ({ same: document.activeElement === element, connected: element.isConnected }))
      if (!state.same || !state.connected) {
        lost.push(`${label} ${described} after ${key}: focused=${state.same} attached=${state.connected}`)
        break
      }
    }
    await page.keyboard.press('Tab')
    return lost
  })

const typeIntoAll = (page: Page, label: string, container: string) =>
  Effect.gen(function* () {
    const fields = yield* tagFields(page, container)
    const lost: Array<string> = []
    // Tagged again before each field: a search typed into may redraw the fields under it, which is not a lost caret.
    for (let index = 0; index < fields; index += 1) {
      yield* tagFields(page, container)
      lost.push(...(yield* typeKeepingFocus(page, label, index)))
    }
    return { fields, lost }
  })

const Kind = Schema.Struct({ id: Schema.String, params: Schema.Array(Schema.String), instanceKey: Schema.NullOr(Schema.String) })
const State = Schema.Struct({
  kinds: Schema.Array(Kind),
  layout: Schema.Struct({ groups: Schema.Array(Schema.Struct({ panels: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) })) }),
})
const Created = Schema.Struct({ id: Schema.String })
const stateOf = (answer: { readonly structuredContent: unknown }) => Schema.decodeUnknownSync(State)(answer.structuredContent)
const panelsOf = (state: typeof State.Type) => state.layout.groups.flatMap(group => group.panels)

describe('web: fields keep focus while typing', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'every Settings section, every panel kind and the composer keep the typed-into field focused after each key',
      () =>
        Effect.gen(function* () {
          const off = yield* pluginsOffByDefault
          const project = yield* makeProject
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), {
            browserArgs: webmcpBrowser,
            devArgs: ['--project', project],
            env: { NOTRECODE_WEB_ENABLE: [...off, 'federation'].join(','), NOTRECODE_WEB_SETTINGS_OPENS_IN: 'tab', ...jjIdentity },
          })
          const page = yield* open(desktop)
          const failures: Array<string> = []
          let typed = 0

          // Every panel kind the launcher opens; the thread's own kinds show its composer.
          let tools = yield* pairedTools(page, desktop)
          const call = (name: string, input?: Schema.Json) => tools.call(name, input)
          // A field that writes a setting may reload its plugin, which ends the page's pairing: pair again then.
          const pageState = Effect.gen(function* () {
            const answer = yield* call('page.state')
            if (!answer.isError) return stateOf(answer)
            tools = yield* pairedTools(page, desktop)
            return stateOf(yield* call('page.state'))
          })
          const invoke = (operation: string, input: Schema.Json) =>
            tools
              .request(operation, input)
              .pipe(Effect.tap(reply => (reply.ok ? Effect.void : Effect.die(new Error(`${operation} refused: ${JSON.stringify(reply.body)}`)))))
          const threadId = Schema.decodeUnknownSync(Created)((yield* invoke('threads.create', { title: 'Typing', project })).body).id
          yield* invoke('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text: 'One message.' }] })
          let composers = 0
          for (const kind of (yield* pageState).kinds) {
            const before = new Set(panelsOf(yield* pageState).map(panel => panel.id))
            const params = kind.instanceKey === 'threadId' || kind.params.includes('threadId') ? { threadId } : {}
            const opened = yield* call('page.layout.open', { kind: kind.id, params })
            if (opened.isError) continue
            const panels = panelsOf(stateOf(opened)).filter(panel => panel.kind === kind.id)
            const panel = panels.find(candidate => !before.has(candidate.id)) ?? panels.at(-1)
            if (panel === undefined) continue
            yield* call('page.layout.activate', { panel: panel.id })
            yield* seeAttached(page, `[data-wb-body="${panel.id}"]`)
            // A body draws its fields with its data; wait for its loading line to go, as every-panel does.
            yield* Effect.promise(() =>
              page
                .waitForFunction(
                  id => {
                    const body = document.querySelector(`[data-wb-body="${id}"]`)
                    return body instanceof HTMLElement && body.innerText.trim() !== '' && body.querySelector('[aria-busy="true"]') === null
                  },
                  panel.id,
                  { timeout: 30_000 },
                )
                .catch(() => undefined),
            )
            const body = `[data-wb-body="${panel.id}"]`
            composers += yield* Effect.promise(() => page.locator(`${body} #message-draft`).count())
            const result = yield* typeIntoAll(page, `panel ${kind.id}`, body)
            typed += result.fields
            failures.push(...result.lost)
            yield* call('page.layout.close', { panel: panel.id })
          }
          // Settings last: its fields write settings, and a plugin's reload ends the page's pairing the panels use.
          yield* openMenu(page, desktop)
          yield* Effect.promise(() => page.getByRole('button', { name: 'Settings', exact: true }).click())
          yield* seeVisible(page, '[data-settings-panel] [data-settings-section="plugin:webmcp.settings"]', 30_000)
          const sections = yield* Effect.promise(() =>
            // A row with ↗ opens its page in the layout: the panel sweep above typed into it already.
            page
              .locator('[data-settings-panel] [data-settings-section]:not(:has([data-settings-opens]))')
              .evaluateAll(rows => rows.map(row => row.getAttribute('data-settings-section') ?? '')),
          )
          assert.isAbove(sections.length, 10, 'Settings lists the shell and plugin sections')
          for (const section of sections) {
            yield* Effect.promise(() => page.locator(`[data-settings-panel] [data-settings-section="${section}"]`).click())
            yield* seeAttached(page, `[data-settings-section-panel="${section}"]`)
            const result = yield* typeIntoAll(page, `settings ${section}`, '[data-settings-panel] #settings-section-panel')
            typed += result.fields
            failures.push(...result.lost)
          }

          assert.isAbove(composers, 0, 'a thread panel with its composer was typed into')
          assert.isAbove(typed, 40, 'the sweep found the page’s text fields')
          assert.deepStrictEqual(failures, [], 'every field keeps its node and the focus after each key')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process with every plugin on, every Settings section and ~60 panel kinds, each field typed into.
      600_000,
    )
  })
})
