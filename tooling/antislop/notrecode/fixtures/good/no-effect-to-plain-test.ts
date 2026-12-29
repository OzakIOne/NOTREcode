import { it } from '@effect/vitest'
import { Effect } from 'effect'

it.effect('runs its Effect', () => Effect.gen(function* () {
  yield* Effect.void
}))
