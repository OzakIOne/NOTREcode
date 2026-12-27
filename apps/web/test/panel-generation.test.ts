// @vitest-environment happy-dom
import { expect, it } from '@effect/vitest'
import { BrowserHost, Html } from '@effect/ui/html'
import { IslandParams } from '@notrecode/web-plugin'
import { Effect, Layer } from 'effect'
import { documentVersion, emptyLayout, type Layout, type LayoutDocument, Layouts } from '@notrecode/runtime-contracts/layout'
import { createRegistry } from '@notrecode/docklayout/ui/body'
import { LayoutMessage, LayoutModel } from '@notrecode/docklayout/ui/model'
import { layoutCommands, makeLayoutPart } from '@notrecode/docklayout/ui/update'
import { makeLayoutView } from '@notrecode/docklayout/ui/view'
import { LayoutStore } from '@notrecode/docklayout'
import { applyThreadUrl } from '../src/web/layout-url.ts'

const appeared = (element: Element, selector: string) =>
  Effect.callback<Element>(resume => {
    const check = () => {
      const match = element.querySelector(selector)
      if (match) resume(Effect.succeed(match))
    }
    const observer = new MutationObserver(check)
    observer.observe(element, { subtree: true, childList: true, attributes: true })
    check()
    return Effect.sync(() => observer.disconnect())
  })

const url = { thread: 'linked', panel: '', view: '' }
const documentOf = (layout: Layout): LayoutDocument => ({ version: documentVersion, layout, states: {} })
const one = Layouts.openPanel(emptyLayout, { kind: 'thread', params: { threadId: 'one' } })

/** The layout part drawing `drawn`, with a message box per thread panel; `restore` is the store's answer arriving. */
const drawnPage = Effect.fn('drawn page')(function* (documents: { readonly drawn: LayoutDocument; readonly answer: LayoutDocument }) {
  const registry = createRegistry<IslandParams>()
  // As the shell declares it (`shell-layout.ts`): one tab per thread.
  registry.registerKind({ id: 'thread', title: 'Thread', instanceKey: 'threadId', header: 'own' })
  const part = makeLayoutPart({ registry, defaultDocument: () => documents.drawn })
  const view = makeLayoutView(registry)
  const Host = Html.component({ name: 'GenerationHost', model: LayoutModel, message: LayoutMessage }).make({
    init: $ => {
      const started = part.layoutInit()
      return $.set(started.model).run(...started.commands)
    },
    update: ($, message) => {
      const next = part.layoutUpdate($.model, message)
      return $.set(next.model).run(...next.commands)
    },
    subscriptions: $ => part.layoutSubscriptions($.model, message => message),
    view: (h, model) =>
      h.div.attr('data-restored', String(model.restored && Object.keys(model.layout.panels).length)).children(
        h.button.attr('data-answer', '').on('click', LayoutMessage.Restored({ document: documents.answer, notice: '' })),
        view(h, model, {
          wrap: message => message,
          panelView: panel => h.input.attr('data-composer', panel.id),
        }),
      ),
  })
  const element = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const created = document.createElement('div')
      document.body.append(created)
      return created
    }),
    created => Effect.sync(() => created.remove()),
  )
  yield* BrowserHost.mountEffect(Host, {}, element, { head: false }).pipe(
    Effect.provide(layoutCommands.pipe(Layer.provide(Layer.succeed(LayoutStore, { load: Effect.succeed(null), save: () => Effect.void })))),
  )
  const restore = Effect.suspend(() => {
    element.querySelector<HTMLButtonElement>('[data-answer]')?.click()
    return appeared(element, `[data-restored="${Object.keys(documents.answer.layout.panels).length}"]`)
  })

  return { element, restore }
})

it.effect('keeps the linked thread mounted when the stored layout is one tab behind the browser copy', () =>
  Effect.gen(function* () {
    const drawn = applyThreadUrl(documentOf(Layouts.openPanel(one, { kind: 'thread', params: { threadId: 'two' } })), url)
    const page = yield* drawnPage({ drawn, answer: applyThreadUrl(documentOf(one), url, { drawn }) })
    const composer = yield* appeared(page.element, '[data-composer]')
    const selector = '[data-wb-swap-key="thread"]'
    const root = yield* appeared(page.element, selector)
    yield* page.restore
    expect(composer.isConnected).toBe(true)
    expect(page.element.querySelector(selector) === root).toBe(true)
  }),
)

// The layout folds a second tab of one thread, unless it is marked as a copy made on purpose.
it.effect('keeps two panels of one thread apart, each with what was typed in it', () =>
  Effect.gen(function* () {
    const linked = { kind: 'thread', params: { threadId: 'linked' } }
    const twice = Layouts.openPanel(Layouts.openPanel(one, linked), { ...linked, copy: true, to: { _tag: 'Root', edge: 'right' } })
    const drawn = applyThreadUrl(documentOf(twice), url)
    const answer = applyThreadUrl(
      documentOf(Layouts.openPanel(twice, { kind: 'thread', params: { threadId: 'two' }, to: { _tag: 'Center', group: 'g1' } })),
      url,
      { drawn },
    )
    const page = yield* drawnPage({ drawn, answer })
    for (const panel of ['p2', 'p3']) yield* appeared(page.element, `[data-composer="${panel}"]`)
    const boxes = () => [...page.element.querySelectorAll<HTMLInputElement>('[data-composer]')]
    const typed = boxes().filter(box => drawn.layout.panels[box.getAttribute('data-composer') ?? '']?.params['threadId'] === 'linked')
    expect(typed).toHaveLength(2)
    for (const [index, box] of typed.entries()) box.value = `draft ${index}`
    yield* page.restore
    expect(typed.map(box => box.isConnected && box.value)).toEqual(['draft 0', 'draft 1'])
  }),
)
