import { assert, describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { makeHome, resolveHome, userHomeOf } from '../src/home.ts'

/** The home over a named environment and platform: no test reads this machine's. */
const homeOf = (options: { readonly env: Readonly<Record<string, string | undefined>>; readonly platform?: string; readonly directory?: string }) =>
  makeHome({ env: options.env, platform: options.platform ?? 'linux', directory: options.directory })

describe('resolveHome: one rule for the installation home', () => {
  it('MAOCODE_HOME wins over the explicit directory and the documented default', () => {
    assert.strictEqual(resolveHome({ env: { MAOCODE_HOME: '/scratch/home', HOME: '/home/pat' }, directory: '/flag' }), '/scratch/home')
  })

  it('the explicit directory beats the default when MAOCODE_HOME is unset (a test, or a platform data dir past a flag)', () => {
    assert.strictEqual(resolveHome({ env: { HOME: '/home/pat' }, directory: '/scratch/home' }), '/scratch/home')
  })

  it('the documented default is <user home>/.maocode, and an empty variable names nothing', () => {
    assert.strictEqual(resolveHome({ env: { HOME: '/home/pat' } }), '/home/pat/.maocode')
    assert.strictEqual(resolveHome({ env: { HOME: '/home/pat', MAOCODE_HOME: '  ' } }), '/home/pat/.maocode')
    assert.strictEqual(resolveHome({ env: { HOME: '/home/pat/' } }), '/home/pat/.maocode', 'a trailing separator does not double')
    assert.strictEqual(resolveHome({ env: { USERPROFILE: 'C:\\Users\\pat' }, platform: 'win32' }), 'C:\\Users\\pat\\.maocode')
  })

  it('names nothing when neither variable is set', () => {
    assert.isUndefined(resolveHome({ env: {} }))
    assert.isUndefined(userHomeOf({ HOME: '', USERPROFILE: ' ' }))
  })
})

describe('Home: the installation home and the per-user directories', () => {
  it.effect('reads MAOCODE_HOME, else the documented default, and never guesses when neither exists', () =>
    Effect.gen(function* () {
      const explicit = homeOf({ env: { MAOCODE_HOME: '/scratch/home', HOME: '/home/pat' } })
      assert.deepStrictEqual(yield* explicit.explicit, Option.some('/scratch/home'))
      assert.strictEqual(yield* explicit.installation, '/scratch/home')
      assert.deepStrictEqual(yield* explicit.installationOption, Option.some('/scratch/home'))

      const fallback = homeOf({ env: { HOME: '/home/pat' } })
      assert.deepStrictEqual(yield* fallback.explicit, Option.none())
      assert.strictEqual(yield* fallback.installation, '/home/pat/.maocode')

      const none = homeOf({ env: {} })
      const failure = yield* Effect.flip(none.installation)
      assert.strictEqual(failure._tag, 'HomeUnavailable')
      assert.include(failure.hint, 'MAOCODE_HOME')
      assert.deepStrictEqual(yield* none.installationOption, Option.none())
      assert.strictEqual(
        yield* none.user.pipe(
          Effect.flip,
          Effect.map(error => error._tag),
        ),
        'HomeUnavailable',
      )
    }),
  )

  it.effect('takes the platform directories: XDG when absolute, Library on macOS, the dot directories elsewhere', () =>
    Effect.gen(function* () {
      const configured = homeOf({ env: { HOME: '/home/pat', XDG_CONFIG_HOME: '/xdg/config', XDG_CACHE_HOME: 'relative/ignored' } })
      assert.strictEqual(yield* configured.config, '/xdg/config')
      assert.strictEqual(yield* configured.data, '/home/pat/.local/share')
      assert.strictEqual(yield* configured.cache, '/home/pat/.cache')

      const mac = homeOf({ env: { HOME: '/Users/pat' }, platform: 'darwin' })
      assert.strictEqual(yield* mac.config, '/Users/pat/Library/Application Support')
      assert.strictEqual(yield* mac.cache, '/Users/pat/Library/Caches')

      const linux = homeOf({ env: { HOME: '/home/pat' } })
      assert.strictEqual(yield* linux.config, '/home/pat/.config')
    }),
  )

  it.effect('names the per-user state directory host bookkeeping lives in, outside every installation home', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* homeOf({ env: { HOME: '/home/pat', XDG_STATE_HOME: '/xdg/state' } }).state, '/xdg/state')
      assert.strictEqual(yield* homeOf({ env: { HOME: '/home/pat', MAOCODE_HOME: '/scratch/home' } }).state, '/home/pat/.local/state')
      assert.strictEqual(yield* homeOf({ env: { HOME: '/Users/pat' }, platform: 'darwin' }).state, '/Users/pat/Library/Application Support')
      assert.strictEqual(
        yield* homeOf({ env: {} }).state.pipe(
          Effect.flip,
          Effect.map(error => error._tag),
        ),
        'HomeUnavailable',
      )
    }),
  )

  it.effect('a provided directory names the home a scratch test uses', () =>
    Effect.gen(function* () {
      const home = homeOf({ env: { HOME: '/home/pat' }, directory: '/scratch/home' })
      assert.strictEqual(yield* home.installation, '/scratch/home')
      assert.strictEqual(yield* home.user, '/home/pat')
    }),
  )
})
