import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, Path, Schema } from 'effect'
import { expect } from 'vitest'
import { Gates } from '../../gates/gates.ts'
import { OxlintReport } from '../../oxlint-report/report.ts'

/**
 * `notrecode/no-inline-schema-decode` keeps a `Schema.X(…)` handed to `Schema.decode*`, `Schema.encode*` or `Schema.is`
 * at module scope: with the schema JIT on (`apps/cli/src/start.ts`), a schema built inside a function body is compiled
 * again on every call. The rule reads the fixtures config, which enables every notrecode rule; these assertions look at
 * this rule's findings only.
 */
const findings = (root: string, targets: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const result = yield* Gates.runCommand({
      command: `${root}/node_modules/.bin/oxlint`,
      args: ['--config', `${root}/tooling/antislop/notrecode/oxlint.fixtures.json`, '--format=json', ...targets],
      cwd: root,
      timeout: '20 seconds',
    })
    const report = yield* Schema.decodeUnknownEffect(OxlintReport.fromJson)(result.stdout)
    return report.diagnostics.filter(entry => entry.code === 'notrecode(no-inline-schema-decode)')
  })

it.live(
  'reports a schema built inside a function body, and neither the hoisted form nor one closing over a per-call value',
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      const fixtures = `${root}/tooling/antislop/notrecode/fixtures`
      const hits = yield* findings(root, [`${fixtures}/bad/no-inline-schema-decode.ts`, `${fixtures}/good/no-inline-schema-decode.ts`])
      expect(hits.map(hit => `${path.basename(hit.filename)}:${String(hit.labels[0]?.span.line)}`)).toEqual([
        'no-inline-schema-decode.ts:4',
        'no-inline-schema-decode.ts:6',
      ])
    }).pipe(Effect.provide(NodeServices.layer)),
  20_000,
)

it.live(
  'finds no schema built inline for a decode in the two modules that hoisted theirs, the CLI completions and the MCP renderer',
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      const hits = yield* findings(root, [
        `${root}/plugins/mcp/src/schema-fields.ts`,
        `${root}/packages/runtime-contracts/src/render.ts`,
        `${root}/apps/cli/src/commands/completions.ts`,
      ])
      expect(hits.map(hit => `${path.relative(root, hit.filename)}:${String(hit.labels[0]?.span.line)}`)).toEqual([])
    }).pipe(Effect.provide(NodeServices.layer)),
  20_000,
)
