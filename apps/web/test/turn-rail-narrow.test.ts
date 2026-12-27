import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * Owner 2026-12-26: in a narrow pane on a desk the rail stood in the conversation's column, one line per turn, and pushed the
 * messages and the composer out of the window. It gives its room up there; a phone draws it again in a gutter of its own
 * (`thread-room.system.test.ts` measures both). YumCSS folds a `css.class` literal into the page's sheet (an exported or
 * imported constant is not folded), so the declarations are read from the source rather than imported.
 */
describe('the turn rail on a narrow pane', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('draws no rail in a narrow pane, and draws it again on a phone, never in the column’s flow', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const source = yield* fs.readFileString(path.join(import.meta.dirname, '../../../plugins/threads/src/ui/thread-panel-part.ts'))
        const start = source.indexOf('  rail: css.class({')
        assert.isAtLeast(start, 0, 'thread-panel-part.ts styles the rail as styles.rail')
        const declaration = source.slice(start, source.indexOf('\n  }),', start))
        assert.include(declaration, "'@container (inline-size < 768px)': { display: 'none' }", 'a narrow pane draws no rail')
        const phone = declaration.slice(declaration.indexOf('phoneLayout: {'))
        assert.include(phone, "display: 'block'", 'a phone draws it again')
        assert.notInclude(declaration, "position: 'relative'", 'a rail in the flow takes a line per turn from the messages')
      }),
    )
  })
})
