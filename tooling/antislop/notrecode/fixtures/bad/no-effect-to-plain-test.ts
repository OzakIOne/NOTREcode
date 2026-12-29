import { it } from '@effect/vitest'
import { Effect } from 'effect'

it('drops its Effect, so the body never runs', () => Effect.gen(function* () {
  yield* Effect.die('never reached')
}))
