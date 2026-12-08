// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { look } from '../src/web/build-swap.ts'

/**
 * The stylesheet a `--hot` page links follows every build the server serves (plans/work/true-hmr.md B7): a design token
 * edit moves the shell, so only the stylesheet swaps in place, and undoing the edit serves the page's own build again,
 * whose stylesheet must come back. Red before the fix: the page kept the edit's stylesheet, because the swap keyed the
 * link to drop off the page's boot build, which never changed.
 *
 * A stylesheet that fails to load is linked again, a bounded number of times, and never left in the head (B8): red before,
 * one failed load ended the swap and left its broken link behind.
 *
 * happy-dom loads no stylesheet; `handleDisabledFileLoadingAsSuccess` makes each link answer `load`, else `error`. The
 * cases run in order: the page's stylesheet is module state, as it is in a page.
 */

/** happy-dom's own browser settings; every test that declares it, alike. */
declare global {
  var happyDOM: { readonly settings: { readonly device: { prefersReducedMotion: string }; handleDisabledFileLoadingAsSuccess: boolean } }
}

const manifest = (options: { readonly build: string; readonly shell: string; readonly stylesheet: string }) => JSON.stringify({ ...options, views: {} })

const own = manifest({ build: 'own', shell: 'shell-own', stylesheet: 'assets/style-own.css' })
const tokenEdit = manifest({ build: 'token-edit', shell: 'shell-token-edit', stylesheet: 'assets/style-token-edit.css' })

const linked = () => [...document.querySelectorAll('link[rel="stylesheet"]')].map(link => link.getAttribute('href'))

/** Counts the links that answer `error` while the scope lasts; `then` runs after each one. */
const failures = (then: () => void) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const seen = { count: 0 }
      const listener = () => {
        seen.count += 1
        then()
      }
      document.head.addEventListener('error', listener, true)
      return { seen, listener }
    }),
    ({ listener }) => Effect.sync(() => document.head.removeEventListener('error', listener, true)),
  ).pipe(Effect.map(({ seen }) => seen))

describe('the stylesheet a page links across builds', () => {
  it.effect('follows a token edit and comes back when the edit is undone', () =>
    Effect.gen(function* () {
      globalThis.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = '/assets/style-own.css'
      document.head.append(link)

      const edited = yield* Effect.promise(() => look({ ownBuild: 'own', own, served: tokenEdit }))
      assert.strictEqual(edited, 'update', 'a new shell still asks for the reload')
      assert.deepStrictEqual(linked(), ['/assets/style-token-edit.css'], "the edit's stylesheet replaced the page's")

      const undone = yield* Effect.promise(() => look({ ownBuild: 'own', own, served: own }))
      assert.strictEqual(undone, 'current', "the page's own build is served again")
      assert.deepStrictEqual(linked(), ['/assets/style-own.css'], "the page's own stylesheet came back")
    }),
  )

  it.effect('links a stylesheet that failed to load again, and swaps once it loads', () =>
    Effect.gen(function* () {
      globalThis.happyDOM.settings.handleDisabledFileLoadingAsSuccess = false
      const failed = yield* failures(() => (globalThis.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true))
      const outcome = yield* Effect.promise(() => look({ ownBuild: 'own', own, served: tokenEdit }))
      assert.strictEqual(outcome, 'update', 'a new shell still asks for the reload')
      assert.strictEqual(failed.count, 1, 'the first load failed')
      assert.deepStrictEqual(linked(), ['/assets/style-token-edit.css'], "the retry linked the edit's stylesheet, and only it")
    }).pipe(Effect.scoped),
  )

  it.effect('gives up after three failed loads and keeps the stylesheet it shows, with no broken link', () =>
    Effect.gen(function* () {
      globalThis.happyDOM.settings.handleDisabledFileLoadingAsSuccess = false
      const failed = yield* failures(() => undefined)
      const outcome = yield* Effect.promise(() => look({ ownBuild: 'own', own, served: own }))
      assert.strictEqual(outcome, 'update', 'the page asks for the reload')
      assert.strictEqual(failed.count, 3, 'three loads were tried')
      assert.deepStrictEqual(linked(), ['/assets/style-token-edit.css'], 'the stylesheet it shows stays, and no failed link is left')
    }).pipe(Effect.scoped),
  )
})
