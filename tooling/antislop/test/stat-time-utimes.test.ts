import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { expect } from 'vitest'
import { Gates } from '../../gates/gates.ts'
import { OxlintReport } from '../../oxlint-report/report.ts'

it.live(
  'reports a utimes time read back from stat under test directories, not a whole-second constant',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const cwd = yield* fs.makeTempDirectoryScoped()
      const bad = `declare const files: any
const before = files.stat('a')
const mtime = files.getOrThrow(before.mtime)
files.utimes('a', mtime, mtime)
files.utimes('a', before.atime, before.mtime)
files.utimes('a', new Date(before.mtimeMs - 1_000), new Date(0))
`
      const good = `declare const files: any
declare const input: { mtime: number }
const pinned = new Date(1_700_000_000_000)
files.utimes('a', pinned, pinned)
files.utimes('a', new Date('2020-01-01T00:00:00Z'), new Date(5 * 1_000))
files.utimes('a', new Date(input.mtime), new Date(input.mtime))
`
      const test = path.join(cwd, 'test')
      yield* fs.makeDirectory(test)
      yield* fs.writeFileString(path.join(test, 'bad.ts'), bad)
      yield* fs.writeFileString(path.join(test, 'good.ts'), good)
      yield* fs.writeFileString(path.join(cwd, 'source.ts'), bad)
      const result = yield* Gates.runCommand({
        command: path.join(root, 'node_modules/.bin/oxlint'),
        args: ['--config', path.join(root, '.oxlintrc.json'), '--format=json', cwd],
        cwd: root,
        timeout: '10 seconds',
      })
      const report = yield* Schema.decodeUnknownEffect(OxlintReport.fromJson)(result.stdout)
      const hits = report.diagnostics.filter(entry => entry.code === 'notrecode(no-stat-time-into-utimes)')
      expect(hits.map(hit => [path.basename(hit.filename), hit.labels[0]?.span.line])).toEqual([
        ['bad.ts', 4],
        ['bad.ts', 5],
        ['bad.ts', 6],
      ])
      expect(new Set(hits.map(hit => hit.severity))).toEqual(new Set(['error']))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  15_000,
)
