import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { expect } from 'vitest'
import { Gates } from '../../gates/gates.ts'
import { OxlintReport } from '../../oxlint-report/report.ts'

it.live(
  'only reports wall-clock calls and fixed sleeps under test directories',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const cwd = yield* fs.makeTempDirectoryScoped()
      const bad = `import { Effect } from 'effect'
Date.now()
new Date()
setTimeout(() => undefined, 100)
globalThis.setTimeout(() => undefined, 100)
Effect.sleep('100 millis')
sleep(100)
`
      const good = `new Date(0)
Date.parse('2020-01-01')
const timerName = 'setTimeout(() => {}, 100)'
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
      const rule = 'notrecode(no-wall-clock-in-tests)'
      const hits = report.diagnostics.filter(entry => entry.code === rule)
      expect(hits.map(hit => [path.basename(hit.filename), hit.labels[0]?.span.line])).toEqual(Array.from({ length: 6 }, (_, index) => ['bad.ts', index + 2]))
      expect(new Set(hits.map(hit => hit.severity))).toEqual(new Set(['error']))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  15_000,
)
