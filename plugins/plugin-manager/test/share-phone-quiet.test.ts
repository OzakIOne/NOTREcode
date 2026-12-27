import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/** Under a phone’s project header Share has no border and no fill at rest, still a 44 px target. */
describe('the thread head’s Share on a phone', () => {
  it.effect('draws without its outline under the project header', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = yield* fs.readFileString(path.resolve(import.meta.dirname, '../src/ui/share-entry.ts'))
      const start = source.indexOf('  share: css.class({')
      assert.isAtLeast(start, 0, 'the share recipe exists')
      const share = source.slice(start, source.indexOf('\n  }),', start))
      assert.match(share, /\[data-phone-header="project"\] &/u)
      assert.match(share, /borderColor: 'transparent'/u)
      assert.match(source, /classes\(headerChip\.outlined, styles\.share\)/u)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
