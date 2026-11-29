import * as NodeServices from '@effect/platform-node/NodeServices'
import { type Browser, chromium, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import declaration from '../../../plugins/ai-accounts/ui/scenes.ts'
import { sandboxIndex, serveSandbox } from '../sandbox/serve.ts'
import { captureFile, capturing, captureLink, captureScheme, captureViewport, sceneReady } from './scene-captures.ts'
import { writeScreenshot } from './screenshot-write.ts'

/**
 * The Accounts scene in the viewer (`plans/sandbox.md` §5B; `plugins/ai-accounts/ui/scenes.ts`): the real
 * `Accounts` component, mounted by `apps/web/sandbox/islands.ts` on the scene's fake kernel, drawn at the viewport the
 * feature reference names. The declarations are the proof's headline — the three captures a feature reference embeds are
 * derived from them — so the ids are asserted before a browser opens one.
 *
 * Nothing here logs in or reaches a provider: every answer is the scene's fixture, and the populated scene holds an
 * account whose last status is `authenticated` (so `readAccounts` asks for no sign-in line) plus one detected login no
 * account uses yet (so the viewer offers to adopt it). The three PNGs the Accounts web feature names
 * (`scene-accounts-empty-1280-dark.png`, `scene-accounts-populated-1280-dark.png`,
 * `scene-accounts-phone-390-dark.png`) are written by this file alone, under `MAOCODE_SCREENSHOTS=1`.
 */

/** One scene this file proves: its id, the viewport it is captured at, and the state the viewer draws. */
interface AccountsScene {
  readonly id: string
  readonly viewport: '1280' | '390'
  readonly state: string
}

const empty: AccountsScene = { id: 'accounts-empty', viewport: '1280', state: 'empty' }
const populated: AccountsScene = { id: 'accounts-populated', viewport: '1280', state: 'populated' }
const phone: AccountsScene = { id: 'accounts-phone', viewport: '390', state: 'phone' }

const accountsScenes: ReadonlyArray<AccountsScene> = [empty, populated, phone]

const appRoot = (path: Effect.Success<typeof Path.Path>) => path.join(import.meta.dirname, '..')

/** The viewer, one page per scene: the browser and the built page live as long as the test that opened them. */
const viewer = (scene: AccountsScene) =>
  Effect.gen(function* () {
    const pages = yield* serveSandbox()
    const browser: Browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch()),
      closed => Effect.promise(() => closed.close()),
    )
    const page: Page = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const opened = await browser.newPage({ viewport: captureViewport(scene.viewport), reducedMotion: 'reduce', colorScheme: captureScheme })
        await opened.goto(`${pages.url}${captureLink(scene.id, scene.viewport)}`)
        return opened
      }),
      opened => Effect.promise(() => opened.close()),
    )
    // A link no declaration owns draws the viewer's own card instead of a frame, so read that before waiting on a scene.
    yield* Effect.promise(() => page.waitForSelector('#scene-frame, #scene-missing', { state: 'attached', timeout: 10_000 }))
    const unknown = yield* Effect.promise(() => page.locator('#scene-missing').count())
    assert.strictEqual(unknown, 0, `the viewer knows scene ${scene.id}`)
    yield* sceneReady(page, scene)
    return page
  })

/** Writes the scene's capture under `MAOCODE_SCREENSHOTS=1`, through the app's own writer; a normal run writes nothing. */
const capture = (options: { readonly scene: AccountsScene; readonly page: Page }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const file = yield* captureFile({ root: appRoot(path), scene: options.scene.id, viewport: options.scene.viewport, scheme: captureScheme })
    if (!capturing) return file
    // At 390 the viewer stacks its list above the stage and lays the stage's header beside the frame, so a phone picture
    // is the frame itself: the scene a person sees, without a caption the docs already carry.
    const bytes = yield* Effect.promise(() =>
      options.scene.viewport === '390'
        ? options.page.locator('#scene-frame').screenshot({ animations: 'disabled' })
        : options.page.screenshot({ animations: 'disabled' }),
    )
    yield* writeScreenshot({ file, bytes })
    return file
  })

/** The viewer's own card for a scene it cannot draw: a still page would make a broken scene look like a passing one. */
const refusals = (page: Page) => Effect.promise(() => page.locator('#scene-refusal').count())

describe('the Accounts scenes', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('declares the empty, populated and phone scenes the Accounts feature links', () =>
      Effect.gen(function* () {
        const index = yield* sandboxIndex()
        const declared = index.filter(entry => entry.scenes.plugin === 'accounts').flatMap(entry => entry.scenes.scenes)
        assert.deepStrictEqual(
          declared.map(scene => scene.id),
          ['accounts-empty', 'accounts-loading', 'accounts-error', 'accounts-populated', 'accounts-phone'],
          'the accounts declaration holds the three linked scenes, plus the loading and error states every plugin owes',
        )
        assert.deepStrictEqual(
          declared.filter(scene => accountsScenes.some(linked => linked.id === scene.id)).map(scene => [scene.id, scene.viewport]),
          accountsScenes.map(scene => [scene.id, scene.viewport === '390' ? 'phone' : 'desktop']),
          'the linked scenes are declared at the viewport their capture is taken at',
        )
        // Discovery found the file it declares: the id the viewer looks its island up by is the plugin id it stamped.
        assert.strictEqual(declaration.plugin, 'accounts')
        assert.deepStrictEqual(
          declaration.scenes.map(scene => scene.id),
          declared.map(scene => scene.id),
        )
      }),
    )

    it.effect('answers reads only: the populated scene declares no account mutation', () =>
      Effect.sync(() => {
        const listed = declaration.scenes.find(scene => scene.id === 'accounts-populated')
        assert.isDefined(listed)
        assert.deepStrictEqual(
          listed?.fixtures.map(fixture => fixture.operation),
          ['accounts.detect', 'accounts.list'],
          'an authenticated account needs no sign-in line, so the scene asks for no login and no write',
        )
      }),
    )
  })

  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'draws the empty scene: one sentence and one action, never a blank frame',
      () =>
        Effect.gen(function* () {
          const page = yield* viewer(empty)
          yield* Effect.promise(() => page.locator('#accounts-empty').waitFor({ timeout: 10_000 }))
          const text = yield* Effect.promise(() => page.locator('#scene-frame').innerText())
          assert.include(text, 'No AI account yet')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#accounts-add').isVisible()), true, 'Add an account is visible')
          assert.strictEqual(yield* refusals(page), 0, 'the scene rendered the real component, not a refusal card')
          yield* capture({ scene: empty, page })
        }),
      120_000,
    )

    it.effect(
      'draws the populated scene: the real account by name, signed in, and the login it offers to adopt',
      () =>
        Effect.gen(function* () {
          const page = yield* viewer(populated)
          const row = page.locator('#scene-frame [data-account="claude-work"]')
          yield* Effect.promise(() => row.waitFor({ timeout: 10_000 }))
          const text = yield* Effect.promise(() => page.locator('#scene-frame').innerText())
          assert.include(text, 'Work Claude')
          assert.include(text, 'signed in')
          assert.strictEqual(yield* Effect.promise(() => row.getAttribute('data-auth')), 'signed in')
          // The detected Codex login is adopted, never signed in here: the scene answers no account mutation.
          assert.strictEqual(yield* Effect.promise(() => page.locator('#accounts-adopt-codex').isVisible()), true, 'Use this login is visible')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#accounts-adopt-all').count()), 0, 'one pending login offers its own row')
          assert.strictEqual(yield* refusals(page), 0, 'the scene rendered the real component, not a refusal card')
          yield* capture({ scene: populated, page })
        }),
      120_000,
    )

    it.effect(
      'draws the phone scene at 390 px: no horizontal overflow, and its controls on screen',
      () =>
        Effect.gen(function* () {
          const page = yield* viewer(phone)
          yield* Effect.promise(() => page.locator('#scene-frame [data-account="claude-work"]').waitFor({ timeout: 10_000 }))
          const overflow = yield* Effect.promise(() =>
            page.evaluate(() => {
              const frame = document.querySelector('#scene-frame')
              return {
                page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                frame: frame === null ? 0 : frame.scrollWidth - frame.clientWidth,
              }
            }),
          )
          assert.isAtMost(overflow.page, 1, 'the page fits 390 px')
          assert.isAtMost(overflow.frame, 1, 'the scene frame fits 390 px')
          const adopt = page.locator('#accounts-adopt-codex')
          assert.strictEqual(yield* Effect.promise(() => adopt.isVisible()), true, 'Use this login is visible on a phone')
          const box = yield* Effect.promise(() => adopt.boundingBox())
          assert.isNotNull(box, 'the adopt button has a box on a phone')
          assert.isAtMost((box?.x ?? 0) + (box?.width ?? 0), 390, 'the adopt button is inside the viewport')
          assert.strictEqual(yield* refusals(page), 0, 'the scene rendered the real component, not a refusal card')
          yield* capture({ scene: phone, page })
        }),
      120_000,
    )
  })
})
