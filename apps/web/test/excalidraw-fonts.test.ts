import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * The whiteboard editor's fonts are served by the app itself (`public/excalidraw/`), with the library's license beside them.
 * This pins three things: every font the editor names is there, the folder is exactly what the installed library ships
 * (an upgrade that changes the files fails here until the copy is refreshed), and the editor's path is set by a classic
 * script that `index.html` loads before any module, so it never asks esm.sh.
 */
describe('the editor fonts come from the app', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('serves every font the editor names, the same files the library ships, with its license beside them', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const web = path.resolve(import.meta.dirname, '..')
        const library = path.resolve(web, '../../plugins/whiteboard/node_modules/@excalidraw/excalidraw')
        const served = path.join(web, 'public/excalidraw')

        const source = yield* fs.readFileString(path.join(library, 'dist/prod/index.js'))
        const named = [...new Set([...source.matchAll(/"\.\/(fonts\/[^"]+\.woff2)"/gu)].map(match => match[1] ?? ''))].sort()
        assert.isAbove(named.length, 0, 'the library names no font: the pattern no longer matches its source')

        const listing = (directory: string) =>
          Effect.map(fs.readDirectory(directory, { recursive: true }), files =>
            files
              .map(file => file.split(path.sep).join('/'))
              .filter(file => file.endsWith('.woff2'))
              .map(file => `fonts/${file}`)
              .sort(),
          )
        const vendored = yield* listing(path.join(served, 'fonts'))
        const shipped = yield* listing(path.join(library, 'dist/prod/fonts'))

        assert.deepStrictEqual(
          named.filter(font => !vendored.includes(font)),
          [],
          'the editor names fonts the app does not serve: refresh public/excalidraw/ from the library',
        )
        assert.deepStrictEqual(vendored, shipped, 'public/excalidraw/fonts differs from what the library ships')
        assert.strictEqual(
          yield* fs.readFileString(path.join(served, 'LICENSE')),
          yield* fs.readFileString(path.join(library, 'LICENSE')),
          'the license beside the fonts is not the library’s',
        )
      }),
    )

    it.effect('sets the editor path in a classic script the page loads before its module entry', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const web = path.resolve(import.meta.dirname, '..')
        const boot = yield* fs.readFileString(path.join(web, 'public/excalidraw-boot.js'))
        assert.include(boot, "window.EXCALIDRAW_ASSET_PATH = '/excalidraw/'", 'the boot script does not set the app’s font path')

        const html = yield* fs.readFileString(path.join(web, 'index.html'))
        const bootTag = html.indexOf('<script src="/excalidraw-boot.js"></script>')
        const moduleEntry = html.indexOf('<script type="module" src="/src/web/entry.ts"></script>')
        assert.isAtLeast(bootTag, 0, 'index.html does not load the editor path')
        assert.isBelow(bootTag, moduleEntry, 'the editor path must load before the module entry')
      }),
    )
  })
})
