import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { runCliIn } from '@notrecode/cli-testing'
import { recordOutput } from '@notrecode/cli-testing/recording'
import { scratch } from '@notrecode/cli-testing/scratch'

/**
 * The one line `notre plugins info <id>` prints about a built-in this installation changed, in each of the three things
 * an update can say about a change: carried over the version that ships, in conflict with it, or not carried at all.
 *
 * The record and the note the update left are files an installation really holds (`plugin-overrides.json` and
 * `plugin-updates/<id>/carry.json`), and the copy it names is this checkout's own package folder, so the words are the
 * ones a real installation prints. Each is recorded under `artifacts/` (`NOTRECODE_SCREENSHOTS=1`), with the home, the
 * project and the checkout as placeholders.
 */

// A CLI start loads the CLI and every built-in plugin.
const boots = 30_000

/** The note an update leaves at `<home>/plugin-updates/<id>/carry.json`, as `builtin-carry.ts` writes it. */
interface CarryNote {
  readonly status: 'carried' | 'conflict' | 'unusable'
  readonly from: string | null
  readonly to: string | null
  readonly conflicts: ReadonlyArray<{
    readonly kind: 'text'
    readonly paths: ReadonlyArray<string>
    readonly author: 'changed'
    readonly edited: 'changed'
  }>
  readonly reason: string | null
  readonly next: string
}

/** The note an update leaves, and the line a person reads about it. */
const said: ReadonlyArray<readonly [string, CarryNote, string]> = [
  [
    'plugins-info-copy-carried',
    { status: 'carried', from: '1.0.0', to: '1.1.0', conflicts: [], reason: null, next: 'notre plugins edit undo budgets' },
    'your change was made against version 1.0.0 and is in version 1.1.0, which this installation ships',
  ],
  [
    'plugins-info-copy-conflict',
    {
      status: 'conflict',
      from: '1.0.0',
      to: '1.1.0',
      conflicts: [{ kind: 'text', paths: ['src/limits.ts'], author: 'changed', edited: 'changed' }],
      reason: null,
      next: 'notre plugins edit start budgets',
    },
    'your change was made against version 1.0.0 and this installation ships version 1.1.0, where src/limits.ts disagrees',
  ],
  [
    'plugins-info-copy-waiting',
    {
      status: 'unusable',
      from: '1.0.0',
      to: '1.1.0',
      conflicts: [],
      reason: "the merged copy of budgets is no longer that built-in's package",
      next: 'notre plugins edit start budgets',
    },
    "nothing came over version 1.1.0: the merged copy of budgets is no longer that built-in's package",
  ],
]

describe('plugins info on a built-in this installation changed', () => {
  it.live(
    'prints the one line about the copy that runs, for a change carried, in conflict, or not carried at all',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const checkout = path.resolve(import.meta.dirname, '..', '..', '..')
        // The copy the record names is the built-in's own package folder in this checkout: a package the boot can load,
        // so `plugins info` answers about a built-in that really runs from an edited copy.
        const copy = path.join(checkout, 'plugins', 'budgets')
        const base = `sha256-${'0'.repeat(64)}`
        const notre = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const writeChange = (note: CarryNote) =>
          Effect.gen(function* () {
            yield* fs.makeDirectory(path.join(dirs.home, 'plugin-updates', 'budgets'), { recursive: true })
            yield* fs.writeFileString(
              path.join(dirs.home, 'plugin-overrides.json'),
              `${JSON.stringify({ overrides: [{ plugin: 'budgets', directory: copy, base }] }, null, 2)}\n`,
            )
            yield* fs.writeFileString(
              path.join(dirs.home, 'plugin-updates', 'budgets', 'carry.json'),
              `${JSON.stringify({ plugin: 'budgets', directory: copy, base, at: 0, ...note }, null, 2)}\n`,
            )
          })

        for (const [name, note, message] of said) {
          yield* writeChange(note)
          const told = yield* notre('plugins', 'info', 'budgets')
          assert.isTrue(told.success, told.output)
          assert.include(told.stdout, `copy      ${message}`, `${name}: the copy line says what became of the change`)
          yield* recordOutput({
            directory: 'apps/cli/artifacts',
            name,
            command: 'notre plugins info budgets',
            text: told.output,
            replace: [
              [dirs.root, '<tmp>'],
              [checkout, '<checkout>'],
            ],
          })
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
