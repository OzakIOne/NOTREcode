import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect } from 'effect'
import type { WaitingRequest } from '../src/contracts.ts'
import { makeWaitingTable } from '../src/waiting.ts'

const request = (id: string, machine: string): WaitingRequest => ({
  id,
  machine,
  arguments: ['/usr/bin/systemctl', 'restart', '--', 'nginx.service'],
  reason: { text: 'the deploy', writtenBy: 'agent' },
  askedBy: { id: 'agent-1', kind: 'agent' },
  expiresAt: 1_800_000,
})

describe('the waiting table', () => {
  it.effect('a refusal after the window already answered reports that it came too late', () =>
    Effect.gen(function* () {
      const waiting = yield* makeWaitingTable
      const answer = yield* Deferred.make<string>()
      yield* waiting.publish({ request: request('box-1', 'box'), answer })
      assert.isTrue(yield* Deferred.succeed(answer, '{"op":"approve","signature":"c2ln"}'))
      const late = yield* waiting.answer('box-1', '{"op":"refuse"}')
      assert.isDefined(late)
      assert.isFalse(late?.applied)
      assert.strictEqual(late?.request.machine, 'box')
    }),
  )

  it.effect('a claim is one step, so two asks at once let exactly one through', () =>
    Effect.gen(function* () {
      const waiting = yield* makeWaitingTable
      const [first, second] = yield* Effect.all([waiting.claim('box'), waiting.claim('box')], { concurrency: 'unbounded' })
      assert.isTrue(first !== second)
      assert.isTrue(first || second)
      yield* waiting.release('box')
      assert.isTrue(yield* waiting.claim('box'))
    }),
  )
})
