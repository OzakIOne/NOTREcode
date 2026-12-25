import { loadChunk } from '@notrecode/web-plugin/chunk-load'
import { PageRoutes } from '@notrecode/web-plugin/page-route'
import { Effect } from 'effect'
import { readStoredMode, shouldOpenZenRoute } from './zen-mode-pref.ts'

/**
 * Phone-only (`<= 767 px`) Zen route: takes the browser when `?zen=1` is present or when this device stored Zen as its
 * default phone mode (unless `?full=1` asks for the full workspace). Desktop viewports always decline and open the full
 * workspace instead.
 */
export default PageRoutes.connected({
  id: 'zen',
  open: input => {
    const isPhoneViewport = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia('(max-width: 767px)').matches : false
    const open = shouldOpenZenRoute({
      search: input.address.search,
      storedMode: readStoredMode(),
      isPhoneViewport,
    })
    return open
      ? Effect.orDie(loadChunk(() => import('./zen-page.ts'))).pipe(
          Effect.flatMap(page => Effect.forkDetach(page.mountZenPage({ container: input.container, resources: input.resources }))),
          Effect.as(true),
        )
      : Effect.succeed(false)
  },
})
