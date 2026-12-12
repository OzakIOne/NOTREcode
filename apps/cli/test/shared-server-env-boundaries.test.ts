import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { envKey } from '../src/shared-server/environment.ts'

const key = new Uint8Array(32).fill(7)

describe('shared server slot key boundaries', () => {
  it.effect('a value holding a newline and name=value is not the same slot as two entries', () =>
    Effect.gen(function* () {
      const forged = yield* envKey({ key, env: { NOTRECODE_A: 'x\nNOTRECODE_B=y' } })
      const split = yield* envKey({ key, env: { NOTRECODE_A: 'x', NOTRECODE_B: 'y' } })
      assert.notStrictEqual(forged, split)
    }),
  )

  it.effect('insertion order and the server’s own variables still do not split a slot', () =>
    Effect.gen(function* () {
      const first = yield* envKey({ key, env: { NOTRECODE_B: 't', NOTRECODE_A: 's\nz' } })
      const reordered = yield* envKey({
        key,
        env: {
          NOTRECODE_A: 's\nz',
          NOTRECODE_B: 't',
          NOTRECODE_SHARED_SERVER: 'off',
          NOTRECODE_SHARED_SERVER_IDLE_MS: '5',
          PATH: '/x',
        },
      })
      assert.strictEqual(reordered, first)
    }),
  )
})
