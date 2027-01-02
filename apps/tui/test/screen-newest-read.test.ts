import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import setupScreen from '@notrecode/plugin-manager/tui/setup'
import type { Connection } from '@notrecode/sdk/client'
import { Deferred, Effect, Fiber } from 'effect'
import { runCommand } from '../src/app/commands.ts'
import { step } from '../src/app/loop.ts'
import { type Command, type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { scratchHome } from './harness.ts'

/**
 * A screen reads its rows again after an action, and also whenever the plugins change under it, so two reads can be on
 * their way at once. The one that began last speaks for the screen: a slower, older one that arrives after it must not
 * put back what the person just changed. The Setup screen is the example, on a real installation: a skipped step
 * must stay skipped.
 */

ScreenRegistry.remember(setupScreen)

await loadedBoot()
const stepId = 'harness/first-thread'

/** The real connection, whose next answer to `operation` is kept back, once it was read, until `release` is done. */
const holding = (inner: Connection, operation: string) =>
  Effect.gen(function* () {
    const answered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    let armed = false
    const connection: Connection = {
      ...inner,
      invokeEncoded: (id, input) => {
        if (!armed || id !== operation) return inner.invokeEncoded(id, input)
        armed = false
        return inner.invokeEncoded(id, input).pipe(Effect.tap(() => Effect.andThen(Deferred.succeed(answered, undefined), Deferred.await(release))))
      },
    }

    return { connection, answered, release, arm: () => void (armed = true) }
  })

describe('a screen with two reads on their way', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'keeps the skip a person made when an older read answers last',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const inner = yield* bootedConnection({ home, project: null })
          yield* Effect.addFinalizer(() => inner.close)
          const held = yield* holding(inner, 'onboarding.status')

          let model: Model = { ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }), connection: 'ready', focus: 'composer' }
          /** Applies one message and runs what it asks for, and what those answers ask for, to the end. */
          const send = (message: Msg): Effect.Effect<void> =>
            Effect.suspend(() => {
              const next = step(model, message, [])
              model = next.model
              return Effect.forEach(next.commands, command => runCommand(held.connection, command, send), { discard: true })
            })
          const press = (id: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id, text: '' } } })
          const type = (text: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text } } })
          const screen = () => (model.overlay._tag === 'Screen' ? model.overlay : undefined)
          const label = () => screen()?.rows.find(row => row.key === stepId)?.label ?? '(no row)'

          for (const character of '/setup') yield* send(type(character))
          yield* send(press('return'))
          assert.include(label(), 'needs setup', 'the step starts as one to do')

          // The older read: the server answered it before the skip, and its answer is still on the way.
          const reload: Command = { _tag: 'LoadScreen', id: 'setup', operation: 'onboarding.status', input: {}, query: '' }
          held.arm()
          const older = yield* Effect.forkChild(runCommand(held.connection, reload, send))
          yield* Deferred.await(held.answered)

          const row = screen()?.rows.findIndex(each => each.key === stepId) ?? 0
          for (let index = 0; index < row; index++) yield* send(press('down'))
          yield* send(type('s'))
          assert.include(label(), 'skipped', 'the skip and the read after it reached the screen')

          yield* Deferred.succeed(held.release, undefined)
          yield* Fiber.join(older)
          assert.include(label(), 'skipped', 'the older answer changed nothing')
        }).pipe(Effect.scoped),
      20_000,
    )

    // A turn that starts and ends quickly reads the status line twice. The read from its start, answering last, would put
    // "1 running" back beside "done", and nothing reads the line again until the next turn.
    it.effect(
      'keeps the newer status line when the read from the start of a turn answers last',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const inner = yield* bootedConnection({ home, project: null })
          yield* Effect.addFinalizer(() => inner.close)
          const held = yield* holding(inner, 'ui.statusItems')
          const arrived: Array<string> = []
          const read = (name: string) =>
            runCommand(held.connection, { _tag: 'LoadStatusItems', thread: null }, message => Effect.sync(() => void arrived.push(`${name} ${message._tag}`)))

          held.arm()
          const older = yield* Effect.forkChild(read('start'))
          yield* Deferred.await(held.answered)
          yield* read('end')
          assert.deepStrictEqual(arrived, ['end StatusItemsLoaded'], 'the newer read does not wait for the older one')

          yield* Deferred.succeed(held.release, undefined)
          yield* Fiber.join(older)
          assert.deepStrictEqual(arrived, ['end StatusItemsLoaded'], 'the older answer never reaches the line')
        }).pipe(Effect.scoped),
      20_000,
    )
  })
})
