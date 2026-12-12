import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { instructions, platform, tree } from './fixtures.ts'

/**
 * The default global roots follow the platform, never one hand-written layout: a `~/.config/notrecode` written into the
 * default loads nothing on macOS, a `~/Library/Application Support` one loads nothing on Linux, and a foreign harness's
 * folder in the list would read another product's instructions into every thread.
 */
describe('the default global instruction roots', () => {
  it.effect('on macOS read Application Support, not a unix dotfolder and not another harness home', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/Library/Application Support/notrecode/AGENTS.md': 'global mac',
        'home/.config/notrecode/AGENTS.md': 'global unix',
        'home/.dsh/AGENTS.md': 'global dsh',
        'repo/.jj/repo': '',
      })
      const service = yield* instructions({ home: `${root}/home`, platform: 'darwin' })
      const resolved = yield* service.resolve({ cwd: `${root}/repo` })
      assert.deepStrictEqual(
        resolved.documents.map(document => document.content),
        ['global mac'],
      )
    }).pipe(Effect.provide(platform)),
  )

  it.effect('on Linux read the XDG config directory, not another harness home', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/.config/notrecode/AGENTS.md': 'global unix',
        'home/Library/Application Support/notrecode/AGENTS.md': 'global mac',
        'home/.dsh/AGENTS.md': 'global dsh',
        'repo/.jj/repo': '',
      })
      const service = yield* instructions({ home: `${root}/home`, platform: 'linux' })
      const resolved = yield* service.resolve({ cwd: `${root}/repo` })
      assert.deepStrictEqual(
        resolved.documents.map(document => document.content),
        ['global unix'],
      )
    }).pipe(Effect.provide(platform)),
  )

  it.effect('on Windows read the roaming application data directory', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/AppData/Roaming/notrecode/AGENTS.md': 'global windows',
        'home/.config/notrecode/AGENTS.md': 'global unix',
        'repo/.jj/repo': '',
      })
      const service = yield* instructions({ home: `${root}/home`, platform: 'win32' })
      const resolved = yield* service.resolve({ cwd: `${root}/repo` })
      assert.deepStrictEqual(
        resolved.documents.map(document => document.content),
        ['global windows'],
      )
    }).pipe(Effect.provide(platform)),
  )

  it.effect('a person can still add their own roots on top of the platform default', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/.config/notrecode/AGENTS.md': 'global unix',
        'extra/AGENTS.md': 'global extra',
        'repo/.jj/repo': '',
      })
      const service = yield* instructions({ home: `${root}/home`, platform: 'linux', globalRoots: [`${root}/extra`] })
      const resolved = yield* service.resolve({ cwd: `${root}/repo` })
      assert.deepStrictEqual(
        resolved.documents.map(document => document.content),
        ['global extra'],
      )
    }).pipe(Effect.provide(platform)),
  )
})
