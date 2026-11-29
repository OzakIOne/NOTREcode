import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { sandboxIndex, serveSandbox } from '../sandbox/serve.ts'
import { captureFile, captureLink, capturing, captureViewport, captureScheme, sceneReady } from './scene-captures.ts'
import { writeScreenshot } from './screenshot-write.ts'

/**
 * One capture per scene, named after its stable id (`plans/sandbox.md` §5B; §5, "a capture per plugin, by scene id"): the
 * picture a feature reference and the docs embed derive from the declarations alone, so a scene that gains or renames an id
 * gains or renames its picture, and two scenes can never share one.
 *
 * Only `MAOCODE_SCREENSHOTS=1` writes, through the app's own writer (`screenshot-write.ts`: under 0.1 % changed pixels the
 * committed PNG stays). A normal run still proves the picture would frame the real island — every scene opens at its
 * declared viewport, in dark, until the scene's own state is drawn — and writes no file.
 */

const appRoot = (path: Effect.Success<typeof Path.Path>) => path.join(import.meta.dirname, '..')

describe('the scene captures', () => {
  it.layer(NodeServices.layer)(it => {
    it('names one PNG per scene by its stable id, at its declared viewport and the canonical scheme', () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const index = yield* SceneIndex.discover(path.resolve(import.meta.dirname, '../../..'))
        const files = yield* Effect.forEach(
          index.flatMap(entry => entry.scenes.scenes),
          scene => captureFile({ root: appRoot(path), scene: scene.id, viewport: scene.viewport === 'phone' ? '390' : '1280', scheme: captureScheme }),
        )
        const names = files.map(file => path.basename(file))
        assert.deepStrictEqual(names, [
          'scene-accounts-empty-1280-dark.png',
          'scene-accounts-loading-1280-dark.png',
          'scene-accounts-error-1280-dark.png',
          'scene-accounts-populated-1280-dark.png',
          'scene-accounts-phone-390-dark.png',
          'scene-backlog-empty-1280-dark.png',
          'scene-backlog-loading-1280-dark.png',
          'scene-backlog-error-1280-dark.png',
          'scene-backlog-populated-1280-dark.png',
          'scene-backlog-phone-390-dark.png',
          'scene-budgets-empty-1280-dark.png',
          'scene-budgets-loading-1280-dark.png',
          'scene-budgets-error-1280-dark.png',
          'scene-budgets-populated-1280-dark.png',
          'scene-budgets-phone-390-dark.png',
          'scene-health-empty-1280-dark.png',
          'scene-health-loading-1280-dark.png',
          'scene-health-error-1280-dark.png',
          'scene-health-populated-1280-dark.png',
          'scene-health-phone-390-dark.png',
          'scene-inbox-empty-1280-dark.png',
          'scene-inbox-loading-1280-dark.png',
          'scene-inbox-error-1280-dark.png',
          'scene-inbox-populated-1280-dark.png',
          'scene-inbox-phone-390-dark.png',
          'scene-portals-empty-1280-dark.png',
          'scene-portals-loading-1280-dark.png',
          'scene-portals-error-1280-dark.png',
          'scene-portals-populated-1280-dark.png',
          'scene-portals-phone-390-dark.png',
        ])
        assert.strictEqual(new Set(names).size, names.length, 'two scenes never share a capture')
        for (const file of files) assert.strictEqual(path.dirname(file), path.join(appRoot(path), 'artifacts'))
      }))

    it('builds each link from the scene id and its declared viewport: a capture and a person load one page', () =>
      Effect.sync(() => {
        assert.strictEqual(captureLink('health-loading', '1280'), '/?scene=health-loading&viewport=1280&scheme=dark')
        assert.strictEqual(captureLink('health-phone', '390'), '/?scene=health-phone&viewport=390&scheme=dark')
        assert.deepStrictEqual(captureViewport('390'), { width: 390, height: 844 })
        assert.deepStrictEqual(captureViewport('1280'), { width: 1280, height: 800 })
      }))
  })

  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'opens every scene at its own viewport until its state is drawn, and writes its PNG only under MAOCODE_SCREENSHOTS=1',
      () =>
        Effect.gen(function* () {
          const pages = yield* serveSandbox()
          const index = yield* sandboxIndex()
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const root = appRoot(path)
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            closed => Effect.promise(() => closed.close()),
          )
          const written: Array<{ readonly file: string; readonly report: string }> = []
          for (const found of index.flatMap(entry => entry.scenes.scenes)) {
            const viewport = found.viewport === 'phone' ? '390' : '1280'
            const page = yield* Effect.acquireRelease(
              Effect.promise(async () => {
                const opened = await browser.newPage({ viewport: captureViewport(viewport), reducedMotion: 'reduce', colorScheme: 'dark' })
                await opened.goto(`${pages.url}${captureLink(found.id, viewport)}`)
                return opened
              }),
              (page: Page) => Effect.promise(() => page.close()),
            )
            yield* sceneReady(page, found)
            const file = yield* captureFile({ root, scene: found.id, viewport, scheme: captureScheme })
            if (capturing)
              written.push({ file, report: yield* writeScreenshot({ file, bytes: yield* Effect.promise(() => page.screenshot({ animations: 'disabled' })) }) })
            else written.push({ file, report: 'not written' })
          }
          assert.lengthOf(written, index.flatMap(entry => entry.scenes.scenes).length)
          if (capturing) for (const capture of written) assert.isTrue(yield* fs.exists(capture.file), `${capture.file} exists after writing it`)
        }),
      120_000,
    )
  })
})
