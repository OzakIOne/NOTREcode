import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { maoCommandFor } from '../src/index.ts'
import { environment } from './harness.ts'

/** The `mao` a hint prints (the waiting sign-in page, the serve log, the inbox) reaches the installation that printed it. */
describe('maoCommandFor', () => {
  it.effect('the default home needs no NOTRECODE_HOME', () =>
    maoCommandFor({ home: '/home/ada/.maocode' }).pipe(
      Effect.map(command => assert.strictEqual(command, 'mao')),
      Effect.provide(environment({ HOME: '/home/ada' })),
    ),
  )

  it.effect('another home is named, quoted for the shell when it has to be', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* maoCommandFor({ home: '/srv/maocode' }), 'NOTRECODE_HOME=/srv/maocode mao')
      assert.strictEqual(yield* maoCommandFor({ home: "/srv/ada's home" }), `NOTRECODE_HOME='/srv/ada'\\''s home' mao`)
    }).pipe(Effect.provide(environment({ HOME: '/home/ada' }))),
  )

  it.effect('without HOME, no home counts as the default', () =>
    maoCommandFor({ home: '/home/ada/.maocode' }).pipe(
      Effect.map(command => assert.strictEqual(command, 'NOTRECODE_HOME=/home/ada/.maocode mao')),
      Effect.provide(environment({})),
    ),
  )
})
