import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { launchBrowser } from '@notrecode/web-testing'
import { Effect, FileSystem, Path } from 'effect'
import * as Base64 from 'effect/encoding/Base64'
import { themePagePolicy } from './theme-page-policy.ts'

// T21a checks browser support under the served policy, independently of any particular theme.
it.effect('a data worker draws successive frames with Canvas alone and with Three.js under the page policy', () =>
  Effect.gen(function* () {
    const policy = yield* themePagePolicy
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const three = yield* fs.readFileString(path.resolve(import.meta.dirname, '../../../plugins/themes/node_modules/three/build/three.core.js'))
    const browser = yield* launchBrowser()
    const page = yield* Effect.promise(() => browser.newPage())
    yield* Effect.promise(async () => {
      await page.route('https://theme.test/', route =>
        route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': policy }, body: '<!doctype html><title>Theme</title>' }),
      )
      await page.goto('https://theme.test/')
    })
    for (const library of ['', three]) {
      const source = `${library}
        const ctx = new OffscreenCanvas(1, 1).getContext('2d')
        for (const color of ['#ff0000', '#0000ff']) {
          ctx.fillStyle = ${library ? 'new Color(color).getStyle()' : 'color'}
          ctx.fillRect(0, 0, 1, 1)
          postMessage([...ctx.getImageData(0, 0, 1, 1).data])
        }`
      const frames = yield* Effect.promise(() =>
        page.evaluate(async code => {
          const worker = new Worker('data:text/javascript;base64,' + code, { type: 'module' })
          try {
            return await new Promise<number[][]>((resolve, reject) => {
              const pixels: number[][] = []
              worker.onerror = event => reject(new Error(event.message))
              worker.onmessage = event => {
                pixels.push(event.data)
                if (pixels.length === 2) resolve(pixels)
              }
            })
          } finally {
            worker.terminate()
          }
        }, Base64.encode(source)),
      )
      assert.deepStrictEqual(frames, [
        [255, 0, 0, 255],
        [0, 0, 255, 255],
      ])
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
