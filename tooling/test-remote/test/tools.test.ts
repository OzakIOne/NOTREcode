import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Tools } from '../tools.ts'

const tree = new Map(
  Object.entries({
    'plugins/a/test/direct.test.ts': "ChildProcess.make('jj', ['log'])",
    'plugins/a/test/harness.ts': "import { deep } from '../../b/test/deep.ts'",
    'plugins/b/test/deep.ts': "import './harness-loop.ts'\nexport const deep = () => run({ command: 'jj' })",
    'plugins/b/test/harness-loop.ts': "import './deep.ts'",
    'plugins/a/test/through-helpers.test.ts': "import { repo } from './harness.ts'",
    'plugins/a/test/stub.sh': 'jj new',
    'plugins/a/test/starts-stub.test.ts': "path.join(here, 'stub.sh')",
    'plugins/a/src/store.ts': "run('jj')",
    'plugins/a/test/product.test.ts': "import { store } from '../src/store.ts'\nimport './gone.ts'",
    'plugins/a/test/other-word.test.ts': "const jjWidth = 'a-jj'",
  }),
)

describe('the test files that run a tool', () => {
  it.effect('finds one that names it, itself or through the test helpers it loads, and not one that only loads product code', () =>
    Effect.gen(function* () {
      const files = [...tree.keys()].filter(file => file.endsWith('.test.ts'))
      const found = yield* Tools.filesNaming({ tool: 'jj', files, read: file => Effect.succeed(tree.get(file) ?? '') })
      assert.deepStrictEqual(found, ['plugins/a/test/direct.test.ts', 'plugins/a/test/through-helpers.test.ts', 'plugins/a/test/starts-stub.test.ts'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('reads the version whatever build stands behind it, and none from words without one', () => {
    assert.deepStrictEqual(['jj 0.48.0-7c41378fabc3', 'jj 0.48.0', 'command not found'].map(Tools.versionIn), ['0.48.0', '0.48.0', undefined])
  })
})
