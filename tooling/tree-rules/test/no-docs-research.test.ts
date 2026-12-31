import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * `docs/research` stays deleted. It was folded on 2026-12-13 (research notes live in `research/`, decisions in `plans/`)
 * and a PR recreated it the same day with council transcripts and pictures, because the council skills said "save each
 * answer in a round folder" without saying where. Round folders live outside the public repository.
 */
describe('no docs/research', () => {
  it.effect('the tree has no docs/research folder', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
      const exists = yield* fs.exists(path.join(root, 'docs/research'))
      assert.isFalse(
        exists,
        'delete docs/research: keep council rounds and transcripts in your scratch or a temp dir, put a note in research/ and the decision in a plans/ row or the owning README',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
