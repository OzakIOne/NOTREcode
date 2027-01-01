import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { expect } from 'vitest'
import { Gates } from '../../gates/gates.ts'
import { OxlintReport } from '../../oxlint-report/report.ts'

it.live(
  'reports an Effect handed to a plain it or test, whose body would never run, and leaves it.effect and run Effects alone',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const cwd = yield* fs.makeTempDirectoryScoped()
      const bad = `import { it, test as check } from '@effect/vitest'
import { Effect } from 'effect'
it('a', () => Effect.gen(function* () { yield* Effect.die('never runs') }))
check('b', () => Effect.sync(() => undefined).pipe(Effect.scoped))
it.only('c', () => { return Effect.void })
it.skip('d', () => Effect.gen(function* () {}), 60_000)
`
      const good = `import { it } from '@effect/vitest'
import { Effect } from 'effect'
const local = { it: (name: string, body: () => unknown) => body() }
it.effect('a', () => Effect.gen(function* () {}))
it.live('b', () => Effect.void)
it('c', () => Effect.runPromise(Effect.void))
it('d', () => Effect.void.pipe(Effect.runSync))
it('e', async () => Effect.void)
it('f', () => { Effect.runSync(Effect.void) })
local.it('g', () => Effect.void)
`
      const unrelated = `import { Effect } from 'effect'
const it = (name: string, body: () => unknown) => body()
it('h', () => Effect.void)
`
      yield* fs.writeFileString(path.join(cwd, 'bad.test.ts'), bad)
      yield* fs.writeFileString(path.join(cwd, 'good.test.ts'), good)
      yield* fs.writeFileString(path.join(cwd, 'unrelated.test.ts'), unrelated)
      const result = yield* Gates.runCommand({
        command: path.join(root, 'node_modules/.bin/oxlint'),
        args: ['--config', path.join(root, '.oxlintrc.json'), '--format=json', cwd],
        cwd: root,
        timeout: '10 seconds',
      })
      const report = yield* Schema.decodeUnknownEffect(OxlintReport.fromJson)(result.stdout)
      const hits = report.diagnostics.filter(entry => entry.code === 'notrecode(no-effect-to-plain-test)')
      expect(hits.map(hit => [path.basename(hit.filename), hit.labels[0]?.span.line])).toEqual([
        ['bad.test.ts', 3],
        ['bad.test.ts', 4],
        ['bad.test.ts', 5],
        ['bad.test.ts', 6],
      ])
      expect(new Set(hits.map(hit => hit.severity))).toEqual(new Set(['error']))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  15_000,
)
