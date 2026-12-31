import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * Callers that meet another plugin through `@notrecode/runtime-contracts` and not through that plugin. Each case reads
 * sources of several plugins or of an app, so it lives with the repository's checks: a plugin's own tests read its folder.
 */

/**
 * The callers that ask the seam for a second opinion. Each one reaches `decide.ask` by id and reads the answer with the
 * shared decoder, so the question shape, the operation id and the verdict never drift apart between them.
 */
const adviceCallers = [
  'plugins/watchtower/src/extract.ts',
  'plugins/goals/src/plugin.ts',
  'plugins/memory/src/plugin.ts',
  'plugins/backlog/src/service.ts',
  'plugins/tools-core/src/approvals.ts',
  'plugins/integration-queue/src/flake-advice.ts',
]

/** What the contract leaf is imported for, as a caller writes it. */
const adviceLeafImport = "from '@notrecode/runtime-contracts/decision-advice'"

/** A caller's own copy of the seam: the operation id, or the two verdicts it may answer. */
const handwrittenAdvice = /Schema\.Literals\(\s*\['pass',\s*'fail'\]\s*\)|['"]decide\.ask['"]/gu

const sourceOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = path.resolve(import.meta.dirname, '../../..')

    return { file, text: yield* fs.readFileString(path.join(root, file)) }
  })

describe('decision advice', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('every caller asks by the leaf id and decodes with the leaf decoder', () =>
      Effect.gen(function* () {
        const sources = yield* Effect.forEach(adviceCallers, sourceOf, { concurrency: 6 })
        assert.deepStrictEqual(
          sources.filter(source => !source.text.includes(adviceLeafImport)).map(source => source.file),
          [],
          'each caller imports @notrecode/runtime-contracts/decision-advice',
        )
        assert.deepStrictEqual(
          sources.filter(source => !source.text.includes('DecisionAdvice.')).map(source => source.file),
          [],
          'each caller decodes the answer with DecisionAdvice',
        )
      }),
    )

    it.effect('no caller keeps its own operation id or verdict literals', () =>
      Effect.gen(function* () {
        const sources = yield* Effect.forEach(adviceCallers, sourceOf, { concurrency: 6 })
        const handwritten = sources.flatMap(source => Array.from(source.text.matchAll(handwrittenAdvice), match => `${source.file}: ${match[0]}`))
        assert.deepStrictEqual(handwritten, [], 'the leaf owns the id and the verdict literals')
      }),
    )

    it.effect('the leaf is the only declaration of the id and the verdicts', () =>
      Effect.gen(function* () {
        const leaf = yield* sourceOf('packages/runtime-contracts/src/decision-advice.ts')
        assert.include(leaf.text, "'decide.ask'", 'the leaf declares the operation id')
        assert.match(leaf.text, /\[\s*'pass',\s*'fail'\s*\]/u, 'the leaf declares the verdict literals')
      }),
    )
  })
})

/** Every module specifier a TypeScript source declares, as written. */
const specifiersOf = (text: string): ReadonlyArray<string> => [...text.matchAll(/(?:from|import)\s+'([^']+)'/gu)].map(match => match[1] ?? '')

/** What reports a model call's consumption, and what reads a receipt: a hosted profile has no usage plugin. */
const usageCallers = [
  'plugins/models/src/models-plugin.ts',
  'plugins/agent-runtimes/src/turn.ts',
  'plugins/budgets/src/plugin.ts',
  'plugins/budgets/src/engine.ts',
  'plugins/pools/src/plugin.ts',
]

describe('usage receipts', () => {
  it.effect('the producers and the budgets and pools guards reach usage through the contract, not the usage plugin', () =>
    Effect.gen(function* () {
      const sources = yield* Effect.forEach(usageCallers, sourceOf, { concurrency: 5 })
      for (const { file, text } of sources) {
        const specifiers = specifiersOf(text)
        assert.include(specifiers, '@notrecode/runtime-contracts/usage', `${file} reads usage from the contract`)
        for (const rejected of ['@notrecode/usage', '@notrecode/usage/contracts'])
          assert.notInclude(specifiers, rejected, `${file} must not reach usage through ${rejected}`)
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('the servers setting', () => {
  it.effect('the CLI plumbing that decodes a pairing imports no paired-servers module', () =>
    Effect.gen(function* () {
      const specifiers = specifiersOf((yield* sourceOf('apps/cli/src/servers-config.ts')).text)
      assert.deepStrictEqual(
        specifiers.filter(specifier => specifier.includes('@notrecode/paired-servers')),
        [],
        'a `--server` call must not need the paired-servers plugin loaded',
      )
      assert.include(specifiers, '@notrecode/runtime-contracts/servers')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
