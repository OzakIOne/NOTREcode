import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { type DiscoveryOptions, makeDiscovery } from '../src/discovery.ts'
import { tree } from './fixtures.ts'

/** The services an effect needs, read from its type: `never` when the value is not an effect at all. */
type Requirements<E> = E extends Effect.Effect<unknown, unknown, infer R> ? R : never
/** `true` only when `E` needs every service in `R`: the compiler reads this line, no assertion runs it. */
type Needs<E, R> = [R] extends [E] ? true : false

const settings: DiscoveryOptions = {
  globalRoots: [],
  userFiles: [],
  fileNames: ['AGENTS.md'],
  ruleDirectories: ['.claude/rules'],
  workspaceMarkers: ['.git'],
  maxImportDepth: 4,
  externalImports: 'deny',
  maxBytes: 1024 * 1024,
  cacheCapacity: 8,
  racyWindowMillis: 2_000,
  home: '/nonexistent-home',
}

// Compiles only while discovery declares the filesystem it reads with: a requirement erased from the type is `false`.
const declaresItsFilesystem: Needs<Requirements<ReturnType<typeof makeDiscovery>>, FileSystem.FileSystem | Path.Path> = true

describe('discovery declares its filesystem', () => {
  it('needs a FileSystem and a Path rather than answering that the host has none', () => {
    assert.isTrue(declaresItsFilesystem)
  })

  it.effect('reads AGENTS.md through the FileSystem the environment provides', () =>
    Effect.gen(function* () {
      const root = yield* tree({ '.git/HEAD': '', 'AGENTS.md': 'root instructions' })
      const { discover } = yield* makeDiscovery(settings)
      const view = yield* discover({ cwd: root })
      assert.deepStrictEqual(
        view.entries.map(({ entry }) => [entry.path.slice(root.length + 1), entry.status._tag]),
        [['AGENTS.md', 'Loaded']],
      )
      assert.deepStrictEqual(view.diagnostics, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
