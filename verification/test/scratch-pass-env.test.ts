import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Scratch, ScratchFailure } from '../src/scratch/instance.ts'

const caller = {
  PATH: '/usr/bin',
  DISCORD_GUILD: '123456789012345678',
  NOTRECODE_SECRET_DISCORD_BOT_TOKEN: 'value-that-must-never-print',
}

describe('scratch up --pass-env', () => {
  it.effect('hands the server exactly the named variables, and nothing else from the caller', () =>
    Effect.gen(function* () {
      const passed = yield* Scratch.passedEnvironment({ names: 'DISCORD_GUILD', env: caller })
      expect(passed).toEqual({ DISCORD_GUILD: '123456789012345678' })
    }),
  )

  it.effect('reads secret:ALIAS from NOTRECODE_SECRET_ALIAS, the variable the server resolves it from', () =>
    Effect.gen(function* () {
      const passed = yield* Scratch.passedEnvironment({ names: 'secret:DISCORD_BOT_TOKEN,DISCORD_GUILD', env: caller })
      expect(passed).toEqual({ NOTRECODE_SECRET_DISCORD_BOT_TOKEN: 'value-that-must-never-print', DISCORD_GUILD: '123456789012345678' })
    }),
  )

  it.effect('refuses an unset variable by name, with the export to run, and never prints a value', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Scratch.passedEnvironment({ names: 'secret:DISCORD_BOT_TOKEN,MISSING_ONE', env: caller }))
      expect(error).toBeInstanceOf(ScratchFailure)
      expect(error.message).toContain('MISSING_ONE')
      expect(error.hint).toContain('export MISSING_ONE')
      expect(`${error.message} ${error.hint}`).not.toContain('value-that-must-never-print')
    }),
  )

  it.effect('refuses a variable the seal owns, so a pass cannot point the instance at a real home', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Scratch.passedEnvironment({ names: 'NOTRECODE_HOME', env: { NOTRECODE_HOME: '/Users/me/.maocode' } }))
      expect(error.message).toContain('NOTRECODE_HOME')
      expect(error.hint).toContain('--pass-env')
    }),
  )
})
