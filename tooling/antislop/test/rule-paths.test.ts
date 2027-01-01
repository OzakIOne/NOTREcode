import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { expect } from 'vitest'
import { Gates } from '../../gates/gates.ts'
import { OxlintReport } from '../../oxlint-report/report.ts'

it.live(
  'a path-scoped rule matches its directory, not any path that spells the letters (a workspace named …-sandbox is not /db/)',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const cwd = yield* fs.makeTempDirectoryScoped()
      const source = `import { Effect } from 'effect'
export const read = Effect.promise(() => import('./other.ts'))
`
      const sandbox = path.join(cwd, 'agent-os-sandbox', 'src')
      const database = path.join(cwd, 'store', 'src', 'db')
      yield* fs.makeDirectory(sandbox, { recursive: true })
      yield* fs.makeDirectory(database, { recursive: true })
      yield* fs.writeFileString(path.join(sandbox, 'boot.ts'), source)
      yield* fs.writeFileString(path.join(database, 'rows.ts'), source)
      const result = yield* Gates.runCommand({
        command: path.join(root, 'node_modules/.bin/oxlint'),
        args: ['--config', path.join(root, '.oxlintrc.json'), '--format=json', cwd],
        cwd: root,
        timeout: '10 seconds',
      })
      const report = yield* Schema.decodeUnknownEffect(OxlintReport.fromJson)(result.stdout)
      const hits = report.diagnostics.filter(entry => entry.code === 'effect-antislop(no-fallible-database-promise)')
      expect(hits.map(hit => path.relative(cwd, hit.filename))).toEqual([path.join('store', 'src', 'db', 'rows.ts')])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  15_000,
)

it.live(
  'a glob path option matches whole segments, not the letters of a checkout directory (a workspace named …-plugins-… is not plugins/)',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const cwd = yield* fs.makeTempDirectoryScoped()
      const source = `import { Effect } from 'effect'
export const read = (rows: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const findings: Array<string> = []
    for (const row of rows) findings.push(yield* Effect.succeed(row))
    return findings
  })
`
      const outside = path.join(cwd, 'agent-imp-tui-plugins-configure', 'verification', 'src')
      const inside = path.join(cwd, 'packages', 'x', 'src')
      yield* fs.makeDirectory(outside, { recursive: true })
      yield* fs.makeDirectory(inside, { recursive: true })
      yield* fs.writeFileString(path.join(outside, 'loop.ts'), source)
      yield* fs.writeFileString(path.join(inside, 'loop.ts'), source)
      const result = yield* Gates.runCommand({
        command: path.join(root, 'node_modules/.bin/oxlint'),
        args: ['--config', path.join(root, '.oxlintrc.json'), '--format=json', cwd],
        cwd: root,
        timeout: '10 seconds',
      })
      const report = yield* Schema.decodeUnknownEffect(OxlintReport.fromJson)(result.stdout)
      const hits = report.diagnostics.filter(entry => entry.code === 'effect-antislop(no-sequential-effect-yield-in-loop)')
      expect(hits.map(hit => path.relative(cwd, hit.filename))).toEqual([path.join('packages', 'x', 'src', 'loop.ts')])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  15_000,
)
