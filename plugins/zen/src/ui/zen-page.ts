import { BrowserHost } from '@effect/ui/html'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { PageThemeHost } from '@notrecode/web-plugin/page-theme'
import { Context, Effect, Layer } from 'effect'
import { ZenApp } from './zen-app.ts'
import { readInitialThreadId } from './zen-mode-pref.ts'

/**
 * The Zen page on the page's one connection: it reads the thread the address names and the theme the host last painted,
 * mounts the Zen app in the page's own container and stays mounted for the tab's life. The whole route is lazy: the
 * browser that never opens Zen downloads none of this.
 */
export const mountZenPage = (options: {
  readonly container: HTMLElement
  readonly resources: Layer.Layer<KernelClient | PageThemeHost>
}): Effect.Effect<never, never, never> =>
  Effect.scoped(
    Layer.build(options.resources).pipe(
      Effect.flatMap(context => {
        const initialThemeMode = Context.get(context, PageThemeHost).stored().mode
        const initialThreadId = readInitialThreadId(typeof globalThis.location === 'undefined' ? '' : globalThis.location.search)
        const withPage = <A, E>(effect: Effect.Effect<A, E, KernelClient | PageThemeHost>): Effect.Effect<A, E, never> => effect.pipe(Effect.provide(context))
        return withPage(BrowserHost.mountEffect(ZenApp, { initialThreadId, initialThemeMode }, options.container))
      }),
      Effect.andThen(Effect.never),
    ),
  )
