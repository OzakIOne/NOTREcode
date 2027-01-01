import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { chatBridgeTakeover } from '../src/index.ts'
import { session } from './harness.ts'

const timeout = 20_000

/** Only one server listens to a bot; moving it is a person's call, previewed unless confirmed. */
describe('chat bridge takeover', () => {
  it.live(
    'previews without confirm, takes the bot over with it, and names the server that held it',
    () =>
      session({}, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const preview = yield* kernel.invoke(chatBridgeTakeover, {})
          assert.deepInclude(preview, { taken: false, previous: null })
          assert.strictEqual(chat.takeovers(), 0, 'a preview changes nothing')
          const taken = yield* kernel.invoke(chatBridgeTakeover, { confirm: true })
          assert.deepInclude(taken, { taken: true, previous: 'other-host (/scratch/other)' })
          assert.strictEqual(chat.takeovers(), 1)
        }),
      ),
    timeout,
  )

  it.live(
    'refuses an agent: moving the bot belongs to a person',
    () =>
      session({}, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const refused = yield* kernel
            .invoke(chatBridgeTakeover, { confirm: true })
            .pipe(withInvocation({ participant: { id: 'agent:helper', kind: 'agent' }, scope: {}, correlationId: 'takeover-test' }), Effect.flip)
          assert.include(JSON.stringify(refused), 'Ask the person to move the chat bot to another server')
          const relayed = yield* kernel
            .invoke(chatBridgeTakeover, { confirm: true })
            .pipe(
              withInvocation({ participant: { id: 'bob', kind: 'human', onBehalfOf: { id: 'alice', kind: 'human' } }, scope: {}, correlationId: 'relayed' }),
              Effect.flip,
            )
          assert.include(JSON.stringify(relayed), 'Ask the person to move the chat bot to another server')
          assert.strictEqual(chat.takeovers(), 0)
        }),
      ),
    timeout,
  )
})
