// @vitest-environment happy-dom
import { Command } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { OperationDenied } from '@notrecode/kernel/errors'
import { decodeSlotConditions } from '@notrecode/runtime-contracts/ui-contribution'
import { slotWhenHolds } from '@notrecode/runtime-contracts/slot-when'
import { IslandEvents, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { pageOperations } from '@notrecode/web-plugin/page-sources'
import { Effect, Layer, Option, Schema, Stream } from 'effect'
import OperationChipIsland, { Message, OperationChipNoDeps, ReadParams } from '../src/ui/operation-chip.ts'
import { operationChip, operationOpenCommand, operationsPanel } from '../src/ui-metadata.ts'
import { LoadOperations, OperationsMessage, ExplainOperation, OperationsNoDeps, operationsUrl } from '../src/ui/operations.ts'
import type { OperationRow } from '../src/operations-view.ts'

/**
 * Owner, 2026-12-15: an answer's `runs.list` or `agent.interrupt` was plain code. An operation id in inline code is a
 * link to it in the Operations panel, only for an operation the page's enabled plugins serve (DSH's code-surface
 * references, dshfiles chat `inline-references.tsx`).
 */
describe('an operation id in inline code', () => {
  it('is offered to the chip only when it is shaped like an operation id', () => {
    assert.strictEqual(operationChip.slot, 'markdown.inline:code')
    assert.strictEqual(operationChip.source.module, '@notrecode/compositions/ui/operation-chip')
    assert.strictEqual(OperationChipIsland.events, IslandEvents)
    const draws = (value: string) => slotWhenHolds({ when: decodeSlotConditions(operationChip.when), params: { value } })
    for (const value of ['runs.list', 'agent.interrupt', 'agent.external.sessions.wake', 'threads.pullRequest.list']) assert.isTrue(draws(value), value)
    for (const value of ['cancelled', 'a8c03454', 'Runs.list', 'runs.', 'runs..list', 'thread-1', 'src/a.ts']) assert.isFalse(draws(value), value)
  })

  it('opens through a page command any channel can run: the Operations panel on that operation', () => {
    assert.deepStrictEqual(operationOpenCommand.run, { _tag: 'OpenPanel', kind: operationsPanel.id, params: { operation: '{input.id}' } })
    assert.deepStrictEqual(operationsPanel.params, ['operation'])
  })

  it.effect('a served operation is a link that opens the Operations panel on it; one the page does not serve stays code', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OperationChipNoDeps, {})
      s.resolve(ReadParams, Message.Params({ id: 'runs.list', known: true }))
      s.expect(Locator.attr('data-operation-chip', 'runs.list')).toHaveText('runs.list')
      s.click(Locator.attr('data-operation-chip', 'runs.list')).emitted(
        IslandEvents.OpenPanel({ kind: 'compositions.operations', params: { operation: 'runs.list' } }),
      )
      const unknown = yield* HtmlScene.make(OperationChipNoDeps, {})
      unknown.resolve(ReadParams, Message.Params({ id: 'foo.ts', known: false }))
      unknown.expect(Locator.attr('data-operation-chip')).toBeAbsent()
      unknown.expect(Locator.tag('code')).toHaveText('foo.ts')
    }),
  )
})

/**
 * Lead review of the Q47 trim, 2027-01-01: the boot list (`ui.operations`) no longer names operations served in-process
 * only, but the Operations panel shows them, so their chip must still open it without the boot answer growing.
 */
describe('an operation id the boot list does not name', () => {
  const asked: Array<string> = []
  const readsOne = Schema.decodeUnknownOption(Schema.Struct({ operation: Schema.String }))
  /** A command run by itself, with no page around it. */
  // SAFETY: the command type allows reads of the page's framework; this command makes none.
  const alone = <A>(answer: Effect.Effect<A, never, Command.FrameworkService>) => answer as Effect.Effect<A>
  /** A page connection that serves `operations.explain` for the ids the generation holds and refuses any other. */
  const client = (generation: ReadonlySet<string>) =>
    KernelClient.of({
      participant: { id: 'reader', kind: 'human' },
      invoke: () => Effect.die('not used'),
      invokeById: (operation, input) => {
        const id = Option.match(readsOne(input), { onNone: () => '', onSome: read => read.operation })
        asked.push(`${operation} ${id}`)
        return generation.has(id)
          ? Effect.succeed({ operation: id })
          : Effect.fail(new OperationDenied({ operationId: id, by: 'kernel', reason: 'no such operation' }))
      },
      stream: () => Stream.empty,
      generations: Stream.empty,
      status: Stream.empty,
      nextAttempt: Stream.empty,
      retryNow: Effect.void,
      protocol: Effect.succeed(2),
      backlog: Effect.succeed({ streams: 0, queued: 0 }),
    })
  const read = (value: string) =>
    Effect.gen(function* () {
      const run = yield* ReadParams
      return yield* alone(run({}))
    }).pipe(
      Effect.provide(
        ReadParams.layer.pipe(
          Layer.provide(Layer.succeed(IslandParams, IslandParams.of({ value }))),
          Layer.provide(Layer.succeed(KernelClient, client(new Set(['runs.list', 'memory.compact.internal'])))),
        ),
      ),
    )

  it.effect('is looked up once and is a link when the generation serves it; a listed one and a missing one ask as they should', () =>
    Effect.gen(function* () {
      pageOperations.provide(new Set(['runs.list']))
      asked.length = 0
      assert.deepStrictEqual(yield* read('runs.list'), Message.Params({ id: 'runs.list', known: true }))
      assert.deepStrictEqual(asked, [], 'a listed id asks nothing')

      assert.deepStrictEqual(yield* read('memory.compact.internal'), Message.Params({ id: 'memory.compact.internal', known: true }))
      assert.deepStrictEqual(yield* read('memory.compact.internal'), Message.Params({ id: 'memory.compact.internal', known: true }))
      assert.deepStrictEqual(asked, ['operations.explain memory.compact.internal'], 'an unlisted id is asked once for the page')

      assert.deepStrictEqual(yield* read('foo.bar'), Message.Params({ id: 'foo.bar', known: false }))
      assert.deepStrictEqual(yield* read('foo.bar'), Message.Params({ id: 'foo.bar', known: false }))
      assert.deepStrictEqual(asked, ['operations.explain memory.compact.internal', 'operations.explain foo.bar'])
      pageOperations.provide(null)
    }),
  )
})

describe('the Operations panel opened on one operation', () => {
  const row = (id: string): OperationRow => ({
    id,
    kind: 'query',
    description: `${id} does a thing`,
    implementedBy: 'core',
    contributions: 1,
    direct: true,
    unresolved: null,
  })

  it.effect('filters to it and opens its plan', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OperationsNoDeps, {})
      s.resolve(operationsUrl.reading, operationsUrl.defaults)
      s.resolve(LoadOperations, OperationsMessage.Loaded({ operations: [row('runs.list'), row('runs.get'), row('threads.list')], focus: 'runs.list' }))
      s.expectExact(ExplainOperation.make({ id: 'runs.list' }))
      s.expect(Locator.attr('data-operation')).toHaveCount(1)
      s.expect(Locator.attr('data-operation', 'runs.list')).toExist()
      assert.strictEqual(s.get(Locator.attr('id', 'operations-filter')).props?.['value'], 'runs.list')
      s.resolve(ExplainOperation, OperationsMessage.ExplainFailed({ id: 'runs.list', message: 'runs.list: gone' }))
      s.expect(Locator.text('runs.list: gone')).toExist()
    }),
  )
})
