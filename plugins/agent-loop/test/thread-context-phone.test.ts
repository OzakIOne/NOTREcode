import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/** The composer’s plus under a phone’s project header and the New page’s quiet controls: bare, a 20 px glyph in 44 px. */
describe('the composer’s plus on a phone', () => {
  it.effect('draws bare under both settings with a 20 px glyph inside its 44 px target', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = yield* fs.readFileString(path.resolve(import.meta.dirname, '../../../packages/web-plugin/src/button-classes.ts'))
      const start = source.indexOf('  composerPlus: css.class({')
      assert.isAtLeast(start, 0, 'the plus recipe exists')
      const plus = source.slice(start, source.indexOf('\n  }),', start))
      assert.include(plus, ':is([data-phone-header="project"], [data-new-page-choosers]) &')
      assert.match(plus, /backgroundColor: 'transparent'/u)
      assert.match(plus, /width: '20px'/u)
      assert.match(plus, /height: '20px'/u)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
