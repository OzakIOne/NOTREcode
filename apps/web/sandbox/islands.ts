import { Context, Effect, Layer, type Scope } from 'effect'
import { IslandParams, mountIsland } from '../src/web/effect-ui/island.ts'
import { KernelClient } from '../src/web/kernel-client.ts'

/**
 * The viewer's one hand-written map: each scene-viewed plugin to the island its `plugins/<id>/ui/scenes.ts` declares
 * against (`plans/sandbox.md` §5B). A scene is data, so it never names the component — discovery must stay Node-safe
 * and hold no DOM — and the component only loads in the page, through this map, when a person opens a scene.
 *
 * A plugin whose scenes exist but are absent here renders the scene's data and says its UI is not wired into the
 * viewer: an unfinished registration, never a blank page.
 */

/** What a mount is handed: the frame's element, and the scene's fake kernel as the page's connection. */
interface SceneDraw {
  readonly element: Element
  readonly client: Context.Service.Shape<typeof KernelClient>
}

/** One plugin's island, as the viewer mounts it. */
export interface SceneIsland {
  /**
   * Loads the plugin's real island and mounts it into the frame's element, answering from the scene's fake kernel. The
   * module loads here, so opening a scene is what costs a plugin's UI, and its events are dropped: a scene shows a
   * state, it does not drive the page around it.
   */
  readonly draw: (scene: SceneDraw) => Effect.Effect<void, Error, Scope.Scope>
}

/** The scene's fake kernel as the service a mounted component reads (`KernelClient`). */
const kernelLayer = (client: Context.Service.Shape<typeof KernelClient>) => Layer.succeed(KernelClient, KernelClient.of(client))

/** One plugin's view module, loaded when a person opens a scene: a module the page cannot load fails that scene alone. */
const loading = <Module>(load: () => Promise<Module>): Effect.Effect<Module, Error> =>
  Effect.tryPromise({ try: load, catch: error => new Error(`the island did not load: ${String(error)}`) })

/** The thread the Portals panel reads: a panel is one thread's portals, and a scene declares them for one thread. */
const sceneThread = 't1'

/** The islands the viewer draws, by plugin: a plugin it does not draw yet has no entry, and its scenes say so. */
const drawn = {
  accounts: {
    draw: ({ element, client }: SceneDraw) =>
      Effect.gen(function* () {
        const module = yield* loading(() => import('../src/web/views/accounts-component.ts'))
        yield* mountIsland({ component: module.Accounts, events: module.AccountsEvents, props: {}, element, layer: kernelLayer(client), onEvent: () => {} })
      }),
  },
  health: {
    draw: ({ element, client }: SceneDraw) =>
      Effect.gen(function* () {
        const module = yield* loading(() => import('../src/web/views/islands/health-component.ts'))
        yield* mountIsland({ component: module.Health, events: module.HealthEvents, props: {}, element, layer: kernelLayer(client), onEvent: () => {} })
      }),
  },
  budgets: {
    draw: ({ element, client }: SceneDraw) =>
      Effect.gen(function* () {
        const module = yield* loading(() => import('../src/web/views/budgets-component.ts'))
        yield* mountIsland({ component: module.Budgets, events: module.BudgetsEvents, props: {}, element, layer: kernelLayer(client), onEvent: () => {} })
      }),
  },
  backlog: {
    draw: ({ element, client }: SceneDraw) =>
      Effect.gen(function* () {
        const module = yield* loading(() => import('../src/web/views/backlog-component.ts'))
        yield* mountIsland({ component: module.Backlog, events: module.BacklogEvents, props: {}, element, layer: kernelLayer(client), onEvent: () => {} })
      }),
  },
  inbox: {
    draw: ({ element, client }: SceneDraw) =>
      Effect.gen(function* () {
        const module = yield* loading(() => import('../src/web/views/islands/notification-inbox.ts'))
        yield* mountIsland({
          component: module.NotificationInbox,
          events: module.NotificationInboxEvents,
          props: {},
          element,
          layer: kernelLayer(client),
          onEvent: () => {},
        })
      }),
  },
  portals: {
    draw: ({ element, client }: SceneDraw) =>
      Effect.gen(function* () {
        const module = yield* loading(() => import('../src/web/views/islands/portals-component.ts'))
        yield* mountIsland({
          component: module.Portals,
          events: module.PortalsEvents,
          props: {},
          element,
          // The panel reads its thread from `IslandParams`, so a scene provides the one thread it declares portals for.
          layer: Layer.merge(kernelLayer(client), Layer.succeed(IslandParams, { threadId: sceneThread })),
          onEvent: () => {},
        })
      }),
  },
}

/**
 * The island for a plugin's scenes, or `undefined` for a plugin the viewer does not draw yet. A plugin it does not draw has
 * no entry in this map, which reads `undefined` for any id — what the viewer says in place of a blank frame.
 */
export const sceneIsland = (plugin: string): SceneIsland | undefined => {
  // SAFETY: `in` checked the id against the map's own keys, so reading that key is one of its entries.
  const id: keyof typeof drawn | undefined = plugin in drawn ? (plugin as keyof typeof drawn) : undefined
  return id === undefined ? undefined : drawn[id]
}
