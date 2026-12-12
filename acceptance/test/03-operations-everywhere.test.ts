import { assert, describe, it } from '@effect/vitest'
import { operationsExplain } from '@maocode/runtime'
import { threadsCreate, threadsList } from '@maocode/threads/contracts'
import { Effect, Schema } from 'effect'
import { buildCli, client, installation, json, maoOk, platform, serve } from './support/installation.ts'

/** Replaces `threads.list`: same storage (through `previous`), ordered by title instead of most recent first. */
const byTitlePlugin = `import { contribute, definePlugin } from '@maocode/kernel'
import { threadsList } from '@maocode/threads/contracts'
import { Effect, Option } from 'effect'

export default definePlugin({
  id: 'threads-by-title',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(threadsList).impl({
      name: 'by-title',
      strength: 'normal',
      run: (input, previous) =>
        Option.match(previous, {
          onNone: () => Effect.succeed({ threads: [], next: null }),
          onSome: next => Effect.map(next(input), page => ({ ...page, threads: [...page.threads].sort((left, right) => left.title.localeCompare(right.title)) })),
        }),
    }),
  ]),
})
`

/** Decorates `threads.create`: a prepare step that files every new thread under triage. */
const triagePlugin = `import { contribute, definePlugin } from '@maocode/kernel'
import { threadsCreate } from '@maocode/threads/contracts'
import { Effect } from 'effect'

export default definePlugin({
  id: 'triage-new-threads',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(threadsCreate).prepare({ name: 'tag-title', map: input => Effect.succeed({ ...input, title: '[triage] ' + input.title }) }),
  ]),
})
`

const Explanation = Schema.Struct({
  operationId: Schema.String,
  steps: Schema.Array(Schema.Struct({ contribution: Schema.String, plugin: Schema.String, phase: Schema.String })),
  impl: Schema.Struct({ winner: Schema.String, shadowed: Schema.Array(Schema.Struct({ contribution: Schema.String, lostBecause: Schema.String })) }),
})
const decodeExplanation = Schema.decodeUnknownEffect(Explanation)

describe('criterion 3: plugins replace and decorate operations without touching callers; explain shows the plan', () => {
  it.live(
    'two installation plugin files change threads.list and threads.create for the CLI and for a transport client alike',
    () =>
      Effect.gen(function* () {
        const cli = yield* buildCli
        const where = yield* installation()
        yield* where.writePlugin('threads-by-title.plugin.ts', byTitlePlugin)
        yield* where.writePlugin('triage-new-threads.plugin.ts', triagePlugin)
        yield* where.writeConfig({ server: { tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }] } })

        // CLI: the unchanged `mao` commands now run the plugins' behavior.
        const alpha = yield* maoOk(cli, where, ['threads', 'new', 'alpha'])
        assert.include(alpha.stdout, '[triage] alpha', 'threads.create was decorated')
        yield* maoOk(cli, where, ['threads', 'new', 'beta'])
        const listed = (yield* maoOk(cli, where, ['threads', 'list'])).stdout
        assert.isBelow(listed.indexOf('[triage] alpha'), listed.indexOf('[triage] beta'), `by title, not most recent first:\n${listed}`)

        // explain, through the same operation surface: who won threads.list, what it shadowed, and the create pipeline.
        const listPlan = yield* decodeExplanation(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'operations.explain', '{"operation":"threads.list"}'])).stdout),
        )
        assert.strictEqual(listPlan.impl.winner, 'threads-by-title/by-title')
        assert.deepInclude(
          listPlan.impl.shadowed.map(entry => entry.contribution),
          'threads/sqlite',
        )
        const createPlan = yield* decodeExplanation(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'operations.explain', '{"operation":"threads.create"}'])).stdout),
        )
        assert.isTrue(
          createPlan.steps.some(step => step.phase === 'prepare' && step.contribution === 'triage-new-threads/tag-title'),
          JSON.stringify(createPlan.steps),
        )
        assert.strictEqual(createPlan.impl.winner, 'threads/sqlite', 'the decorator wraps the first-party implementation')

        // Transport: a client of `mao serve` sees the same behavior, and can ask for the same explanation.
        const served = yield* serve(cli, where, { NOTRECODE_SECRET_ALICE: 'alice-token' })
        const alice = yield* client(served.wsUrl, 'alice-token')
        const gamma = yield* alice.invoke(threadsCreate, { title: 'gamma' })
        assert.strictEqual(gamma.title, '[triage] gamma')
        assert.strictEqual(gamma.createdBy.id, 'alice')
        const remote = yield* alice.invoke(threadsList, {})
        const titles = remote.threads.map(thread => thread.title)
        assert.deepStrictEqual(
          titles,
          [...titles].sort((left, right) => left.localeCompare(right)),
        )
        assert.includeMembers(titles, ['[triage] gamma'])
        const remotePlan = yield* alice.invoke(operationsExplain, { operation: 'threads.list' })
        assert.strictEqual(remotePlan.impl.winner, 'threads-by-title/by-title')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Bundling plus six CLI processes and one server process.
    60_000,
  )
})
