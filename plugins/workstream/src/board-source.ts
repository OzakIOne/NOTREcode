import { makeSharedReads } from '@notrecode/kernel/shared-reads'
import { Effect } from 'effect'

export interface BoardSourceInput {
  readonly root: string
  readonly jj: boolean
  readonly since: number
  readonly changelog: boolean
}

export const makeBoardSource = Effect.fn('workstream board source make')(function* <A, R>(load: (input: BoardSourceInput) => Effect.Effect<A, never, R>) {
  const reads = yield* makeSharedReads<A, never>()

  return (input: BoardSourceInput) => {
    const key = JSON.stringify([input.root, input.jj, input.changelog ? input.since : null])

    return reads.same(key, load(input))
  }
})
