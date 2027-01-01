import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { serveSandbox } from '../sandbox/serve.ts'

/**
 * The scene viewer serves a binary asset as the bytes the build wrote (Q64). A font decoded as text loses its invalid bytes,
 * and the browser then cannot read the face: the scene draws the system fallback, whose width differs from host to host.
 */
describe('the scene viewer serves its binary assets as bytes', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect('the served Geist face is the source file, byte for byte, with its font type', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const pages = yield* serveSandbox()
        // The build also carries the Excalidraw fonts of the scenes that draw them: the test asks for the Geist face by name.
        const face = pages.files.find(file => file.fileName.startsWith('assets/geist-latin-wght-normal-') && file.fileName.endsWith('.woff2'))
        assert.isDefined(face, 'the viewer built the Geist face to serve')
        const source = yield* fs.readFile(path.join(import.meta.dirname, '../src/web/fonts/geist-latin-wght-normal.woff2'))
        const response = yield* Effect.promise(() => fetch(new URL(face!.fileName, pages.url)))
        const served = new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()))
        assert.strictEqual(response.status, 200, 'the face is served')
        assert.strictEqual(response.headers.get('content-type'), 'font/woff2', 'the face is served as a font')
        assert.strictEqual(served.length, source.length, 'the served face has the source size')
        assert.deepStrictEqual(served, source, 'the served face is the source file, byte for byte')
      }),
    )
  })
})
