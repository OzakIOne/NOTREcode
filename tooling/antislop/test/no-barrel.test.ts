import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { expect } from 'vitest'
import { Gates } from '../../gates/gates.ts'
import { OxlintReport } from '../../oxlint-report/report.ts'

/**
 * `notrecode/no-barrel` freezes today's barrels in `no-barrel.allow.json`, each with its reason, and the list only
 * shrinks: every frozen file must still be a barrel when the rule judges it with `{ frozen: false }`, so a file that
 * stopped forwarding (or was moved or deleted) fails here until its line is removed.
 */
const AllowList = Schema.fromJsonString(Schema.Struct({ regenerate: Schema.String, offenders: Schema.Record(Schema.String, Schema.String) }))

it.live(
  'every frozen barrel has a reason and still forwards values from two or more modules',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      const allowList = yield* fs
        .readFileString(path.join(root, 'tooling/antislop/notrecode/no-barrel.allow.json'))
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(AllowList)))
      const frozen = Object.keys(allowList.offenders).toSorted()
      expect(frozen.filter(file => (allowList.offenders[file] ?? '').trim().length < 20)).toEqual([])
      const scratch = yield* fs.makeTempDirectoryScoped()
      const config = path.join(scratch, 'oxlint.json')
      yield* fs.writeFileString(
        config,
        JSON.stringify({
          plugins: ['typescript'],
          jsPlugins: [{ name: 'notrecode', specifier: path.join(root, 'tooling/antislop/notrecode/index.mjs') }],
          categories: { correctness: 'off' },
          rules: { 'notrecode/no-barrel': ['error', { frozen: false }] },
        }),
      )
      const present = yield* Effect.filter(frozen, file => fs.exists(path.join(root, file)))
      const result = yield* Gates.runCommand({
        command: path.join(root, 'node_modules/.bin/oxlint'),
        args: ['--config', config, '--format=json', ...present],
        cwd: root,
        timeout: '30 seconds',
      })
      const report = yield* Schema.decodeUnknownEffect(OxlintReport.fromJson)(result.stdout)
      const offending = new Set(report.diagnostics.filter(entry => entry.code === 'notrecode(no-barrel)').map(entry => path.relative(root, path.resolve(root, entry.filename))))
      expect(
        frozen.filter(file => !offending.has(file)),
        'these frozen files are no longer barrels: delete their lines from tooling/antislop/notrecode/no-barrel.allow.json',
      ).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
)
