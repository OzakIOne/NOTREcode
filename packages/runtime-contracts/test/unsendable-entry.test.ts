import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Logger } from 'effect'
import { contributeUi, type UiDeclaration } from '../src/ui.ts'
import { uiHostPlugin } from '../src/ui-host.ts'

const board: UiDeclaration = {
  _tag: 'PanelKind',
  plugin: 'boards',
  id: 'board',
  title: 'Board',
  params: ['id'],
  instanceKey: 'id',
  source: { _tag: 'Island', module: '@me/boards/ui/board' },
}
/** A panel whose `instanceKey` is not one of its params: a page cannot decode it. */
const counter: UiDeclaration = {
  _tag: 'PanelKind',
  plugin: 'counter',
  id: 'counter',
  title: 'Counter',
  params: ['thread'],
  instanceKey: 'id',
  source: { _tag: 'Island', module: '@me/counter/ui/panel' },
}

const plugin = (id: string, entries: ReadonlyArray<UiDeclaration>) =>
  definePlugin({ id, version: '1.0.0', setup: Effect.succeed([contributeUi({ plugin: id, entries })]) })

describe('one wrong UI entry of one plugin', () => {
  it.effect('is left out of what the page reads and named once, and every other entry still arrives', () =>
    Effect.gen(function* () {
      const warnings: Array<string> = []
      const logger = Logger.make<unknown, void>(options => {
        if (options.logLevel === 'Warn') warnings.push(String(options.message))
      })
      const kernel = yield* makeKernel([uiHostPlugin(), plugin('boards', [board]), plugin('counter', [counter])])
      const read = kernel.invokeEncoded('ui.contributions', {}).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([logger])))

      const first = yield* read
      assert.deepStrictEqual(first, [board], 'the page reads the board; the counter is left out')
      assert.deepStrictEqual(yield* read, [board])
      assert.strictEqual(warnings.length, 1, `named once, not on every read: ${warnings.join(' | ')}`)
      assert.include(warnings[0], 'PanelKind counter/counter')
      assert.include(warnings[0], 'instanceKey id is not one of the panel')
      assert.include(warnings[0], 'notre plugins disable counter')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
