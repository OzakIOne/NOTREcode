import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { envKey } from '../src/shared-server/environment.ts'
import { terminalKey } from '../src/shared-server/terminal-key.ts'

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

describe('the key a live server and a terminal compare', () => {
  const mine = { key, home: '/h', profile: undefined }

  it.effect('names that only describe how the server was started do not keep a terminal out', () =>
    Effect.gen(function* () {
      const terminal = yield* terminalKey({ ...mine, env: { NOTRECODE_API_KEY: 'k' } })
      const server = yield* terminalKey({
        ...mine,
        env: {
          NOTRECODE_API_KEY: 'k',
          NOTRECODE_SERVE_UNIT: 'notrecode-serve.service',
          NOTRECODE_NOTIFY_SOCKET: '/run/n',
          NOTRECODE_PROJECT: '/p',
          NOTRECODE_OPEN: '0',
          NOTRECODE_TEST_OWNER_PID: '1',
          NOTRECODE_TEST_OWNER_PIPE: '1',
        },
      })
      assert.strictEqual(server, terminal)
    }),
  )

  it.effect('a home or profile counts by what is used, however it was given', () =>
    Effect.gen(function* () {
      const flag = yield* terminalKey({ key, home: '/h', profile: 'work', env: {} })
      const variable = yield* terminalKey({ key, home: '/h', profile: 'work', env: { NOTRECODE_HOME: '/h', NOTRECODE_PROFILE: 'work' } })
      assert.strictEqual(flag, variable)
      assert.strictEqual(yield* terminalKey({ ...mine, env: { NOTRECODE_PROFILE: '' } }), yield* terminalKey({ ...mine, env: {} }))
    }),
  )

  it.effect('another secret, another home or another profile is another key', () =>
    Effect.gen(function* () {
      const keys = yield* Effect.all([
        terminalKey({ ...mine, env: { NOTRECODE_API_KEY: 'k' } }),
        terminalKey({ ...mine, env: { NOTRECODE_API_KEY: 'other' } }),
        terminalKey({ ...mine, home: '/elsewhere', env: { NOTRECODE_API_KEY: 'k' } }),
        terminalKey({ ...mine, profile: 'work', env: { NOTRECODE_API_KEY: 'k' } }),
      ])
      assert.strictEqual(new Set(keys).size, keys.length)
    }),
  )
})
