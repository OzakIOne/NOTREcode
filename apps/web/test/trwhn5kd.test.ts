import { assert, it } from '@effect/vitest'
import { Effect } from 'effect'
import { buildTimeout, productionBuild } from './production-build.ts'

it.effect(
  'the page preloads the composer without fetching its attachment tray',
  () =>
    Effect.gen(function* () {
      const files = yield* productionBuild
      const page = files.find(file => file.fileName === 'index.html')
      assert.isDefined(page)
      const links = new Set([...(page?.text ?? '').matchAll(/<link rel="modulepreload"[^>]*href="\/([^"]+)"/gu)].map(match => match[1]))
      const chunks = files.filter(file => file.kind === 'chunk')
      const chunkFor = (module: string) => {
        const chunk = chunks.find(file => file.modules.some(entry => entry.id.endsWith(module)))
        assert.isDefined(chunk, `missing chunk for ${module}`)
        return chunk.fileName
      }
      assert.isTrue(links.has(chunkFor('/threads/src/ui/composer-component.ts')))
      assert.isFalse(links.has(chunkFor('/threads/src/ui/composer-tray-component.ts')))
    }),
  buildTimeout,
)
