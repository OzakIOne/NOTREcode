import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { Effect, Schema } from 'effect'
import { projectsBuiltin } from '../src/builtin.ts'
import { projectsSummary } from '../src/contracts.ts'

const mcpSeam = definePlugin({
  id: 'projects-test-mcp',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const kernelOf = (config: Schema.Json) =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(projectsBuiltin.config)(config)
    const plugins = yield* Effect.promise(() => projectsBuiltin.load(decoded))
    return yield* makeKernel([mcpSeam, ...plugins])
  })

describe('the projects built-in', () => {
  it.effect('is on by default and exposes projects.summary on every channel', () =>
    Effect.gen(function* () {
      assert.isTrue(projectsBuiltin.enabledByDefault)
      const kernel = yield* kernelOf({})
      const exposed = yield* kernel.invoke(toolsExposed, {})
      const entry = exposed.find(candidate => candidate._tag !== 'Resource' && candidate.operation === projectsSummary.id)
      assert.deepInclude(entry, {
        _tag: 'Tool',
        title: 'Project summary',
        readOnly: true,
        cli: { path: ['projects', 'summary'] },
      })
      assert.include(JSON.stringify(entry), '"each":"rows"', 'the CLI and palette show one row per project')
    }).pipe(Effect.scoped),
  )

  it.effect('a generation without the mcp plugin still loads it', () =>
    Effect.gen(function* () {
      const plugins = yield* Effect.promise(() => projectsBuiltin.load({}))
      const kernel = yield* makeKernel(plugins)
      const answer = yield* kernel.invoke(projectsSummary, { part: 'threads', projects: ['/projects/one'] })
      assert.strictEqual(answer.rows[0]?.value._tag, 'Unknown')
    }).pipe(Effect.scoped),
  )
})
