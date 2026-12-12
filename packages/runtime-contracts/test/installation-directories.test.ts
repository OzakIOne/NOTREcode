import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { InstallationDirectories } from '../src/installation-directories.ts'

const onPath = <A>(run: (path: Path.Path) => A) =>
  Effect.gen(function* () {
    return run(yield* Path.Path)
  }).pipe(Effect.provide(NodeServices.layer))

describe('the platform directories', () => {
  it.effect('reads XDG on Linux and falls back to the unix defaults', () =>
    onPath(path => {
      assert.deepStrictEqual(InstallationDirectories.platformOf({ env: { HOME: '/home/ana' }, platform: 'linux', path }), {
        home: '/home/ana',
        config: '/home/ana/.config',
        data: '/home/ana/.local/share',
        cache: '/home/ana/.cache',
      })
      assert.deepStrictEqual(
        InstallationDirectories.platformOf({
          env: { HOME: '/home/ana', XDG_CONFIG_HOME: '/xdg/config', XDG_DATA_HOME: '/xdg/data', XDG_CACHE_HOME: '/xdg/cache' },
          platform: 'linux',
          path,
        }),
        { home: '/home/ana', config: '/xdg/config', data: '/xdg/data', cache: '/xdg/cache' },
      )
    }),
  )

  it.effect('uses the Apple layout on macOS, and an XDG variable a person exported there', () =>
    onPath(path => {
      assert.deepStrictEqual(InstallationDirectories.platformOf({ env: { HOME: '/Users/ana' }, platform: 'darwin', path }), {
        home: '/Users/ana',
        config: '/Users/ana/Library/Application Support',
        data: '/Users/ana/Library/Application Support',
        cache: '/Users/ana/Library/Caches',
      })
      // Home Manager and Nix shells export XDG on macOS: a person who set it means it, so it wins over the Apple default.
      assert.strictEqual(
        InstallationDirectories.platformOf({ env: { HOME: '/Users/ana', XDG_CONFIG_HOME: '/xdg/config' }, platform: 'darwin', path }).config,
        '/xdg/config',
      )
    }),
  )

  it.effect('reads APPDATA and LOCALAPPDATA on Windows, from USERPROFILE when HOME is absent', () =>
    onPath(path => {
      const directories = InstallationDirectories.platformOf({
        env: { USERPROFILE: 'C:\\Users\\ana', APPDATA: 'C:\\Users\\ana\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\ana\\AppData\\Local' },
        platform: 'win32',
        path,
      })
      assert.strictEqual(directories.home, 'C:\\Users\\ana')
      assert.strictEqual(directories.config, 'C:\\Users\\ana\\AppData\\Roaming')
      assert.strictEqual(directories.data, 'C:\\Users\\ana\\AppData\\Local')
      assert.strictEqual(directories.cache, 'C:\\Users\\ana\\AppData\\Local')
      // No USERPROFILE and no APPDATA: nothing is guessed.
      assert.isUndefined(InstallationDirectories.platformOf({ env: {}, platform: 'win32', path }).config)
    }),
  )

  it.effect('resolves no home off a host that names none', () =>
    onPath(path => {
      assert.deepStrictEqual(InstallationDirectories.platformOf({ env: {}, platform: 'linux', path }), {
        home: undefined,
        config: undefined,
        data: undefined,
        cache: undefined,
      })
    }),
  )
})

describe('our own config directory', () => {
  it.effect('is the platform config directory plus notrecode, on every platform', () =>
    onPath(path => {
      assert.strictEqual(InstallationDirectories.configOf({ env: { HOME: '/home/ana' }, platform: 'linux', path }), path.join('/home/ana/.config', 'notrecode'))
      assert.strictEqual(
        InstallationDirectories.configOf({ env: { HOME: '/Users/ana' }, platform: 'darwin', path }),
        path.join('/Users/ana/Library/Application Support', 'notrecode'),
      )
      assert.strictEqual(
        InstallationDirectories.configOf({ env: { APPDATA: 'C:\\Users\\ana\\AppData\\Roaming' }, platform: 'win32', path }),
        path.join('C:\\Users\\ana\\AppData\\Roaming', 'notrecode'),
      )
      assert.isUndefined(InstallationDirectories.configOf({ env: {}, platform: 'linux', path }))
    }),
  )

  it.effect('never names another product, and never a home that is not the platform rule', () =>
    onPath(path => {
      const mine = InstallationDirectories.configOf({ env: { HOME: '/home/ana' }, platform: 'linux', path }) ?? ''
      assert.notInclude(mine, '.dsh')
      assert.notInclude(mine, '~')
    }),
  )
})

describe("another harness's own home", () => {
  it.effect('comes from its documented variable first, then its documented default', () =>
    onPath(path => {
      const unix = { HOME: '/home/ana' }
      assert.strictEqual(InstallationDirectories.harnessesOf({ env: unix, platform: 'linux', path }).dsh, '/home/ana/.dsh')
      assert.strictEqual(InstallationDirectories.harnessesOf({ env: { ...unix, DSH_HOME: '/srv/dsh' }, platform: 'linux', path }).dsh, '/srv/dsh')
      assert.strictEqual(InstallationDirectories.harnessesOf({ env: unix, platform: 'linux', path }).claude, '/home/ana/.claude')
      assert.strictEqual(
        InstallationDirectories.harnessesOf({ env: { ...unix, CLAUDE_CONFIG_DIR: '/srv/claude' }, platform: 'linux', path }).claude,
        '/srv/claude',
      )
      assert.strictEqual(InstallationDirectories.harnessesOf({ env: unix, platform: 'linux', path }).codex, '/home/ana/.codex')
      assert.strictEqual(InstallationDirectories.harnessesOf({ env: { ...unix, CODEX_HOME: '/srv/codex' }, platform: 'linux', path }).codex, '/srv/codex')
    }),
  )

  it.effect('lay OpenCode out the way each OS does, not under .local/share everywhere', () =>
    onPath(path => {
      const linux = InstallationDirectories.harnessesOf({ env: { HOME: '/home/ana' }, platform: 'linux', path }).opencode ?? ''
      assert.strictEqual(linux, path.join('/home/ana/.local/share', 'opencode'))
      const mac = InstallationDirectories.harnessesOf({ env: { HOME: '/Users/ana' }, platform: 'darwin', path }).opencode ?? ''
      assert.strictEqual(mac, path.join('/Users/ana/Library/Application Support', 'opencode'))
      const windows = InstallationDirectories.harnessesOf({ env: { LOCALAPPDATA: 'C:\\Users\\ana\\AppData\\Local' }, platform: 'win32', path }).opencode ?? ''
      assert.strictEqual(windows, path.join('C:\\Users\\ana\\AppData\\Local', 'opencode'))
      assert.notInclude(mac, '.local/share')
    }),
  )

  it.effect('is undefined when neither the variable nor a home is set, so a caller names the setup step', () =>
    onPath(path => {
      assert.strictEqual(InstallationDirectories.harnessesOf({ env: {}, platform: 'linux', path }).dsh, undefined)
    }),
  )
})
