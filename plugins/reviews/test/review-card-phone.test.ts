import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * On a phone the review card’s size line starts on the title’s x (the title sits past the 44 px fold and the 6 px
 * gap, at 54 px from the card’s inner edge: the line’s 4 px inset + 48 px margin + 2 px offset) and its waiting status
 * is warning ink in the sans face.
 */
const recipe = (source: string, name: string) => {
  const start = source.indexOf(`  ${name}: css.class({`)
  assert.isAtLeast(start, 0, `the ${name} recipe exists`)
  return source.slice(start, source.indexOf('\n  }),', start))
}

describe('the review card on a phone', () => {
  it.effect('aligns its size line with the title and draws “waiting for you” in warning sans ink', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = yield* fs.readFileString(path.resolve(import.meta.dirname, '../src/ui/review-card.ts'))
      const size = recipe(source, 'reviewSize')
      assert.match(size, /position: 'relative'/u)
      assert.match(size, /left: '2px'/u)
      const status = recipe(source, 'status')
      assert.match(status, /phone: \{ fontFamily: 'sans' \}/u)
      assert.match(status, /\[data-status="pending"\] &/u)
      assert.match(status, /color: 'warning-ink'/u)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
