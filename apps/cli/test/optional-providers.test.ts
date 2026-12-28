import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { runCliIn } from '@notrecode/cli-testing'
import { scratch, type Scratch } from '@notrecode/cli-testing/scratch'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

const notre = (dirs: Scratch, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

const Listed = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String, status: Schema.String, exposes: Schema.Array(Schema.String) })),
)

const turnOff = Effect.fn('plugins turnOff')(function* (dirs: Scratch, ids: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const builtin = Object.fromEntries(ids.map(id => [id, { enabled: false }]))
  yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { builtin } }))
})

const statusOf = Effect.fn('plugins statusOf')(function* (dirs: Scratch, id: string) {
  const listed = yield* notre(dirs, ['plugins', 'list', '--json'])

  assert.isTrue(listed.success, listed.output)
  return (yield* Schema.decodeUnknownEffect(Listed)(listed.stdout)).find(plugin => plugin.id === id)?.status
})

describe('optional providers', () => {
  live('Plans stays available without Decide', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* turnOff(dirs, ['decide'])
      assert.strictEqual(yield* statusOf(dirs, 'plans'), 'enabled')
    }),
  )
})

for (const provider of ['drafts', 'artifacts']) {
  live(`Spaces opens the page tree without ${provider}`, () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const builtin = { spaces: { enabled: true }, [provider]: { enabled: false } }
      yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { builtin } }))
      const created = yield* notre(dirs, ['ops', 'run', 'spaces.create', '{"title":"Launch","scope":{"kind":"team"}}', '--json'])
      assert.isTrue(created.success, created.output)
      const tree = yield* notre(dirs, ['spaces', 'get', 'launch', '--json'])
      assert.isTrue(tree.success, tree.output)
      assert.include(tree.stdout, '"pages"')
    }),
  )
}
