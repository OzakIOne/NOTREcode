import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * Owner 2026-12-12: dragging the Questions panel wider left its content a 720 px column in the middle of the pane. The
 * panel's column fills the pane, so its drag handle widens the list. Read from the recipe, as the stylesheet rules are.
 */
const recipe = (source: string, name: string) => {
  const start = source.indexOf(`  ${name}: css.class({`)
  assert.isAtLeast(start, 0, `the ${name} recipe exists`)
  return source.slice(start, source.indexOf('\n  }),', start))
}

describe('the Questions panel column', () => {
  it.effect('fills its pane instead of a fixed width', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const column = recipe(yield* fs.readFileString(path.resolve(import.meta.dirname, '../src/ui/questions.ts')), 'column')
      assert.notMatch(column, /maxWidth: '\d+px'/u)
      assert.notMatch(column, /marginInline: 'auto'/u)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
