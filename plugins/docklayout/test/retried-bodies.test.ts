// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { documentVersion, emptyLayout, Layouts } from '@notrecode/runtime-contracts/layout'
import type { IslandParams } from '@notrecode/web-plugin'
import { Effect, Layer } from 'effect'
import { createRegistry } from '../src/ui/body.ts'
import { LayoutMessage, needsReload } from '../src/ui/model.ts'
import { layoutCommands, makeLayoutPart } from '../src/ui/update.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { emptyDocument, labelBody, memoryStore, mounted, registerDemoKinds } from './ui-host.ts'

/**
 * A view whose code was fetched while the connection was down keeps "could not load" until the page reloads; the host
 * says the connection is back, and every failed body asks for its code again (owner round 12, the reconnect bar).
 */
describe('retried bodies', () => {
  it('clears every failed body and loads each again', () => {
    const registry = createRegistry<IslandParams>()
    registerDemoKinds(registry)
    const part = makeLayoutPart({ registry, defaultDocument: emptyDocument })
    const started = part.layoutInit().model
    const failed = part.layoutUpdate(
      part.layoutUpdate(started, LayoutMessage.FailedBody({ key: 'notes', message: 'Disconnected' })).model,
      LayoutMessage.FailedBody({ key: 'slot:a:b', message: 'Disconnected' }),
    ).model
    assert.deepStrictEqual(Object.keys(failed.failed), ['notes', 'slot:a:b'])
    const retried = part.layoutUpdate(failed, LayoutMessage.RetriedBodies())
    assert.deepStrictEqual(retried.model.failed, {}, 'no body still says it failed')
    assert.strictEqual(retried.commands.length, 2, 'one load per failed body')
  })
})

/**
 * A page opened before `notre serve` restarted on a new build fails its next lazy view: the host's `recoverLoad` checks
 * the served build first, so a dropped chunk is loaded again, and a replaced build says in the view that it needs the new
 * version, instead of "This view could not load … Reload the page".
 */
describe('a body that failed to load asks the host first', () => {
  const failingOnce = () => {
    const registry = createRegistry<IslandParams>()
    let calls = 0
    registry.registerKind({
      id: 'flaky',
      title: 'Flaky',
      body: () => {
        calls += 1
        return calls === 1 ? Promise.reject(new TypeError('Failed to fetch dynamically imported module')) : Promise.resolve(labelBody('flaky'))
      },
    })
    return { registry, calls: () => calls }
  }
  const loadCommand = (part: ReturnType<typeof makeLayoutPart<IslandParams>>) => {
    const failed = part.layoutUpdate(part.layoutInit().model, LayoutMessage.FailedBody({ key: 'flaky', message: 'Disconnected' })).model
    const [command] = part.layoutUpdate(failed, LayoutMessage.RetriedBodies()).commands
    if (command?._tag !== 'Effect') throw new Error('RetriedBodies asked for no load')
    return command.effect.pipe(Effect.provide(layoutCommands.pipe(Layer.provide(memoryStore))))
  }

  it.effect('says why it failed when there is no host to ask', () =>
    Effect.gen(function* () {
      const { registry, calls } = failingOnce()
      const part = makeLayoutPart({ registry, defaultDocument: emptyDocument })
      const message = 'TypeError: Failed to fetch dynamically imported module'
      assert.deepStrictEqual(yield* loadCommand(part), LayoutMessage.FailedBody({ key: 'flaky', message }))
      assert.strictEqual(calls(), 1)
    }),
  )

  it.effect('loads it once more when the build is the page’s own', () =>
    Effect.gen(function* () {
      const { registry, calls } = failingOnce()
      const part = makeLayoutPart({ registry, defaultDocument: emptyDocument, recoverLoad: load => Effect.tryPromise(load) })
      assert.deepStrictEqual(yield* loadCommand(part), LayoutMessage.LoadedBody({ key: 'flaky' }))
      assert.strictEqual(calls(), 2)
    }),
  )

  it.effect('says the view needs the new version when the host’s build changed under the page', () =>
    Effect.gen(function* () {
      const { registry } = failingOnce()
      const part = makeLayoutPart({ registry, defaultDocument: emptyDocument, recoverLoad: () => Effect.fail(needsReload) })
      const answer = yield* loadCommand(part)
      assert.deepStrictEqual(answer, LayoutMessage.FailedBody({ key: 'flaky', message: needsReload }))

      const layout = Layouts.openPanel(emptyLayout, { kind: 'flaky', params: {} })
      const element = yield* mounted({
        registry: failingOnce().registry,
        defaultDocument: () => ({ version: documentVersion, layout, states: {} }),
        recoverLoad: () => Effect.fail(needsReload),
      })
      yield* appeared(element, '[data-wb-needs-reload="flaky"]', 'This view needs the new version. Reload to update.')
      assert.isNull(element.querySelector('[data-wb-body-loading]'), 'nothing says it is still loading')
    }),
  )
})
