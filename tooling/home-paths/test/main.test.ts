import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { homePathViolations, scanHomePaths } from '../main.ts'

/**
 * The owner's rule: never assume a file system structure — `~/fleet`, `~/dev/maocode`, `$HOME/.tool` and
 * `/Users/<someone>/…` are one person's layout, and a product that reads them breaks on every other machine. The
 * installation home has one owner (`MAOCODE_HOME`, resolved in `packages/host/src/home.ts`); everything else takes a
 * directory as an option or a service.
 *
 * What this pins: a planted `$HOME/.something` in product code is reported (so the guard can fail, not just pass), and
 * the real tree has no such line outside the small allowlist of files where a home path is the feature.
 */

describe('home paths in product code', () => {
  it('fails a planted $HOME path in product code, and names the line', () => {
    const violations = homePathViolations([
      {
        path: 'plugins/example/src/plugin.ts',
        text: "const tools = process.env['HOME'] + '/.something'\nconst other = '/Users/astahmer/dev'\nconst home = homedir()\n",
      },
    ])
    assert.deepStrictEqual(
      violations.map(violation => [violation.path, violation.line]),
      [
        ['plugins/example/src/plugin.ts', 1],
        ['plugins/example/src/plugin.ts', 2],
        ['plugins/example/src/plugin.ts', 3],
      ],
    )
  })

  it('leaves comments, tests and allowlisted files alone', () => {
    const violations = homePathViolations([
      { path: 'plugins/example/src/plugin.ts', text: '// a person types ~/dev/app\n* $HOME/.cache is theirs\n' },
      { path: 'plugins/example/test/x.test.ts', text: "const p = '$HOME/.x'\n" },
      { path: 'apps/cli/src/main.ts', text: 'const home = env.HOME\n' },
    ])
    assert.deepStrictEqual(violations, [])
  })

  it.effect('the product tree names no home layout outside the allowlist', () =>
    Effect.gen(function* () {
      const violations = yield* scanHomePaths(globalThis.process?.cwd() ?? '.')
      assert.deepStrictEqual(
        violations.map(violation => `${violation.path}:${violation.line} ${violation.text}`),
        [],
        'a home path in product code: take the directory as an option or through @maocode/host instead',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
