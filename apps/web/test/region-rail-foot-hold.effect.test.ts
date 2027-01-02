// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { notrecodePreset } from '@notrecode/design/preset'
import { notificationsLauncher } from '@notrecode/inbox/ui-metadata'
import { LayoutMessage } from '@notrecode/docklayout'
import { createRegistry, slotItemKey } from '@notrecode/docklayout/ui/body'
import { PluginUi } from '@notrecode/docklayout/sources'
import { Rails } from '@notrecode/runtime-contracts/layout'
import { makeDialogHost } from '@notrecode/ui-control/dialog'
import { IslandEvents, type IslandModule, uiWait } from '@notrecode/web-plugin'
import { appeared } from '@notrecode/web-testing/appeared'
import { SceneKernel } from '@notrecode/web-testing/scene'
import { Effect, FileSystem, Path, Schema } from 'effect'
import type { StyleObject, StyleValue } from 'yumcss/types/typings'
import { createCssExtractionService } from 'yumcss/vite/css-extract'
import { KernelClient } from '../src/web/kernel-client.ts'
import { makeRegion, ShellRegions } from '../src/web/shell/regions.ts'
import { type ShellBodyRequirements, ShellLayout, type ShellRegistry } from '../src/web/shell/shell-layout.ts'
import { ShellMessage, ShellModel } from '../src/web/shell/shell-model.ts'
import { makeShellActions, makeShellUpdate } from '../src/web/shell/shell-update.ts'

/**
 * A plugin's item draws nothing until its island's code arrives, and the rail foot's items took no room until then: each
 * arrival grew the foot by a square and lifted every control above the one that landed
 * (`load-steady.system.test.ts` measured 51×151 rising to 51×241 in three frames of a reload). Holding the 30 px square
 * (`buttonClasses.iconHeader`) on every item's wrapper left a permanent hole wherever a page draws nothing for good (no
 * Install on Firefox, Safari, an installed app) and grew the connection dot into a box; holding it for as long as the item
 * lived left the same hole under a view that hides itself for good, as copy-url's does while its placement is unknown.
 * The square is held only while the item waits for its control, and the CSS alone decides it (`styles.held`, regions.ts):
 * the wrapper draws nothing yet, the layout's loading placeholder stands in for the item's code, or the island's root
 * carries the waiting marker (`uiWait`) while its first answer is on its way. An item that gave that answer keeps no
 * square at all. The wrapper says it is a seat with `data-ui-hold`, so a test reads the DOM rather than the style object.
 */

/** A style object as the extractor hands it back: the authored keys, the nested selectors among them. */
type Style = Readonly<Record<string, StyleValue>>

const styleOf = (value: StyleValue | undefined): Style | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  // SAFETY: a `StyleValue` that is an object and not an array is the recursive style object itself.
  return value as Style
}

const objectsIn = (value: StyleValue | ReadonlyArray<StyleValue> | ReadonlyArray<Style>): ReadonlyArray<Style> => {
  const found: Array<Style> = []
  const walk = (current: StyleValue | ReadonlyArray<StyleValue> | ReadonlyArray<Style>) => {
    if (typeof current !== 'object' || current === null) return
    if (Array.isArray(current)) {
      for (const child of current) walk(child)
      return
    }
    // SAFETY: an object that is not an array in a `StyleValue` is the recursive style object itself.
    const record = current as StyleObject
    found.push(record)
    for (const child of Object.values(record)) walk(child)
  }
  walk(value)
  return found
}

/**
 * The three states `styles.held` holds the square in, as regions.ts declares them (`&` is the wrapper itself): nothing
 * drawn yet, the layout's loading placeholder in place of the item's code, and the island's own root marked waiting.
 */
const holdStates = ['&:empty', '&:has([data-wb-body-loading])', `&:has([${uiWait}])`] as const

/** The `styles.held` recipe of regions.ts, as its extractor folds it into the page's sheet. */
const heldRecipe = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.resolve(import.meta.dirname, '../src/web/shell/regions.ts')
  const source = yield* fs.readFileString(file)
  const extractor = createCssExtractionService({ preset: notrecodePreset, matchers: ['@notrecode/design/css'] })
  const held = objectsIn(extractor.extractStyles(source, file, new Set(['css']))).find(recipe => Object.keys(recipe).some(key => key.includes(':empty')))
  assert.isDefined(held, 'regions.ts draws the seat’s hold as styles.held')

  return held ?? {}
}).pipe(Effect.provide(NodeServices.layer))

/** The rail foot as a desktop draws it (`shell-view.ts`'s `railFoot`, compact), the shell's own items in place. */
const makeFoot = (registry: ShellRegistry) => {
  const shell = makeShellUpdate({ registry, shellActions: makeShellActions(Effect.succeed(() => [])), dialogs: makeDialogHost() })
  const { region } = makeRegion({ registry })
  return Html.component({ name: 'RailFoot', model: ShellModel, message: ShellMessage }).make({
    init: $ => $.set(shell.init('').model),
    // The layout's own messages reach the panels model as they do in the page: one of them says a body's code arrived,
    // and the square a wrapper holds is about that body.
    update: ($, message) => $.set(message._tag === 'GotPanelsMessage' ? shell.update($.model, message).model : $.model),
    view: (h, model) =>
      h.div.children(
        region(h, model, {
          name: ShellRegions.railFoot,
          // A plugin's island here draws the rail's square or the menu's row by this (the inbox's bell).
          input: { compact: 'true' },
          key: 'rail-foot',
          drag: Rails.launcherDrag,
          core: {
            // A page that offers no install draws nothing for it: Firefox, Safari, an app already installed.
            'core:install': () => null,
            'core:theme': () => h.span.attr('data-drawn', 'theme'),
            'core:settings': () => h.span.attr('data-drawn', 'settings'),
            // A small dot, never a square.
            'core:connection': () => h.span.attr('id', 'connection').attr('data-status', model.status),
          },
        }),
      ),
  })
}

/** The island the page never answers: the plugin's code is on its way for the length of the test. */
const pendingIsland = () => new Promise<IslandModule<unknown, ShellBodyRequirements>>(() => {})

/**
 * The island every rail foot's view is while its placement is unknown: the inbox's bell, the link and the QR all draw a
 * hidden span marked `uiWait` until `IslandParams` answers with the placement they are drawn in.
 */
const Waiting = Html.component({ name: 'Waiting', model: Schema.Null, message: UiSchema.TaggedEnum({}), events: IslandEvents }).make({
  init: () => null,
  update: {},
  view: h => h.span.attr('hidden', '').attr(uiWait, ''),
})

/** An island that answered with nothing to show for good: its hidden span carries no waiting marker. */
const Nothing = Html.component({ name: 'Nothing', model: Schema.Null, message: UiSchema.TaggedEnum({}), events: IslandEvents }).make({
  init: () => null,
  update: {},
  view: h => h.span.attr('hidden', ''),
})

/** An island whose code the page has: it answers the load with the component it draws. */
const islandOf = (component: IslandModule<unknown, ShellBodyRequirements>['component']) => () =>
  Promise.resolve<IslandModule<unknown, ShellBodyRequirements>>({ component, events: IslandEvents })

/** The foot drawn in a container of its own, mounted with a real registry and a scene's kernel. */
const mount = (registry: ShellRegistry, kernel: SceneKernel) =>
  Effect.gen(function* () {
    const element = yield* Effect.acquireRelease(
      Effect.sync(() => document.body.appendChild(document.createElement('div'))),
      created => Effect.sync(() => created.remove()),
    )
    const root = yield* BrowserHost.mountEffect(makeFoot(registry), {}, element, { head: false }).pipe(
      Effect.provideService(KernelClient, KernelClient.of(kernel.client)),
    )

    return { element, root }
  })

/** One item's wrapper in the rail foot's region: the box the hold is drawn on. */
const wrapper = (element: Element, id: string) => element.querySelector(`[data-ui-region="${ShellRegions.railFoot}"] > [data-ui-item="${id}"]`)

/** The square an item's wrapper is a seat for, `null` when the shell draws it on the first frame instead. */
const seat = (element: Element, id: string) => wrapper(element, id)?.getAttribute('data-ui-hold')

/** The hold states an item's wrapper is in now: `styles.held` holds the square in exactly one of these, or in none. */
const statesOf = (element: Element, id: string) => holdStates.filter(state => wrapper(element, id)?.matches(state.slice(1)) === true)

describe('the rail foot’s seats while a plugin’s item waits', () => {
  it.live('holds the square only in the states it waits in, on the class the CSS reads', () =>
    Effect.gen(function* () {
      const held = yield* heldRecipe

      assert.isFalse(Object.hasOwn(held, 'minHeight'), 'the seat holds no square of its own: an item that answered keeps none')
      assert.deepEqual(
        Object.keys(held).sort(),
        [...holdStates].sort(),
        'it holds one while the wrapper draws nothing, while its code is on its way, or while its root waits',
      )
      for (const state of holdStates) assert.deepEqual(styleOf(held[state]), { minHeight: '30px' }, `${state} keeps the square of the control to come`)
    }),
  )

  it.live('keeps no seat for the Install a page does not offer', () =>
    Effect.gen(function* () {
      const registry = createRegistry<ShellBodyRequirements>()
      ShellLayout.registerKinds(registry)
      const kernel = yield* SceneKernel.make({ scene: 'region-rail-foot-hold', fixtures: [] })
      const { element } = yield* mount(registry, kernel)
      yield* appeared(element, '[data-ui-item="core:install"]')

      assert.isNull(seat(element, 'core:install'), 'a page with no install is no seat at the foot’s top')
      assert.strictEqual(wrapper(element, 'core:install')?.childElementCount, 0, 'the item draws nothing at all here')
      assert.isNull(seat(element, 'core:theme'), 'the theme switch draws on the first frame: its wrapper is no seat')
      assert.isNull(seat(element, 'core:settings'), 'Settings draws on the first frame: its wrapper is no seat')
    }).pipe(Effect.scoped),
  )

  it.live('keeps no seat for the connection dot', () =>
    Effect.gen(function* () {
      const registry = createRegistry<ShellBodyRequirements>()
      ShellLayout.registerKinds(registry)
      const kernel = yield* SceneKernel.make({ scene: 'region-rail-foot-hold', fixtures: [] })
      const { element } = yield* mount(registry, kernel)
      yield* appeared(element, '#connection')

      assert.isNull(seat(element, 'core:connection'), 'a dot stays a dot: its wrapper draws no 30 px box')
    }).pipe(Effect.scoped),
  )

  it.live('holds the square of a plugin’s item while its code is on its way', () =>
    Effect.gen(function* () {
      const registry = createRegistry<ShellBodyRequirements>()
      ShellLayout.registerKinds(registry)
      const kernel = yield* SceneKernel.make({ scene: 'region-rail-foot-hold', fixtures: [] })
      // The inbox registers its launcher as `ui.contributions` lists it: an island the page has not loaded.
      yield* Effect.acquireRelease(
        Effect.sync(() => PluginUi.registerContributions({ registry, entries: [notificationsLauncher], invoke: kernel.client.invoke, island: pendingIsland })),
        dispose => Effect.sync(dispose),
      )
      const { element } = yield* mount(registry, kernel)
      yield* appeared(element, `[data-ui-item="${notificationsLauncher.id}"]`)

      assert.strictEqual(seat(element, notificationsLauncher.id), '30px', 'the foot seats the launcher before its code lands')
      assert.isNotNull(wrapper(element, notificationsLauncher.id)?.querySelector('[data-wb-body-loading]'), 'its code is still on its way')
      assert.deepEqual(statesOf(element, notificationsLauncher.id), ['&:has([data-wb-body-loading])'], 'the placeholder is what the square is held for')
      assert.isNull(seat(element, 'core:connection'), 'the shell’s own items beside it are no seat')
      assert.isNull(seat(element, 'core:install'), 'nor is the Install this page never offers')
    }).pipe(Effect.scoped),
  )

  it.live('holds the square of an item whose code arrived but whose root still waits', () =>
    Effect.gen(function* () {
      const registry = createRegistry<ShellBodyRequirements>()
      ShellLayout.registerKinds(registry)
      const kernel = yield* SceneKernel.make({ scene: 'region-rail-foot-hold', fixtures: [] })
      // The launcher's code is in the page, and its first frames draw a hidden span marked waiting.
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          PluginUi.registerContributions({ registry, entries: [notificationsLauncher], invoke: kernel.client.invoke, island: islandOf(Waiting) }),
        ),
        dispose => Effect.sync(dispose),
      )
      const { element, root } = yield* mount(registry, kernel)
      yield* appeared(element, `[data-ui-item="${notificationsLauncher.id}"] [data-wb-body-loading]`)
      const key = slotItemKey({ slot: ShellRegions.railFoot, id: notificationsLauncher.id })
      yield* Effect.promise(() => registry.load(key))
      root.send(ShellMessage.GotPanelsMessage({ message: LayoutMessage.LoadedBody({ key }) }))
      yield* appeared(element, `[data-ui-item="${notificationsLauncher.id}"] [${uiWait}]`)

      assert.isNull(wrapper(element, notificationsLauncher.id)?.querySelector('[data-wb-body-loading]'), 'its code has arrived')
      assert.deepEqual(statesOf(element, notificationsLauncher.id), [`&:has([${uiWait}])`], 'its root says it waits: the square stays, no give-back')
      assert.isNull(seat(element, 'core:install'), 'the shell’s own items are no seat')
    }).pipe(Effect.scoped),
  )

  it.live('gives the square back once an item has answered with nothing to show', () =>
    Effect.gen(function* () {
      const registry = createRegistry<ShellBodyRequirements>()
      ShellLayout.registerKinds(registry)
      const kernel = yield* SceneKernel.make({ scene: 'region-rail-foot-hold', fixtures: [] })
      // An item whose view hides itself for good: copy-url's own answer, with no waiting marker on it.
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          PluginUi.registerContributions({ registry, entries: [notificationsLauncher], invoke: kernel.client.invoke, island: islandOf(Nothing) }),
        ),
        dispose => Effect.sync(dispose),
      )
      const { element, root } = yield* mount(registry, kernel)
      yield* appeared(element, `[data-ui-item="${notificationsLauncher.id}"] [data-wb-body-loading]`)
      const key = slotItemKey({ slot: ShellRegions.railFoot, id: notificationsLauncher.id })
      yield* Effect.promise(() => registry.load(key))
      root.send(ShellMessage.GotPanelsMessage({ message: LayoutMessage.LoadedBody({ key }) }))
      yield* appeared(element, `[data-ui-item="${notificationsLauncher.id}"] [hidden]`)

      assert.isNotNull(wrapper(element, notificationsLauncher.id)?.querySelector('[hidden]'), 'it drew its final answer: a hidden span')
      assert.deepEqual(statesOf(element, notificationsLauncher.id), [], 'no state holds a square any more: the item left no 30 px hole')
    }).pipe(Effect.scoped),
  )
})
